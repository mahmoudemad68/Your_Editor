/**
 * US-422 decompression bomb: a small, valid MP4 that passes the sampled US-127 validation and
 * then needs several GiB to decode.
 *
 * Validation decodes the first second. Here that is an ordinary 320x180 picture. After it the
 * stream switches in-band to 16000x16000 (384 MB per decoded frame) and asks the decoder to keep
 * 16 reference frames. The picture is flat black, so the large frames compress to about 1 MB.
 */
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const NORMAL_FRAMES = 60;
const HUGE_FRAMES = 16;
const HUGE_SIDE = 16_000;
export const BOMB = {
  durationUs: Math.round(((NORMAL_FRAMES + HUGE_FRAMES) * 1_000_000) / 30),
  normalDurationUs: Math.round((NORMAL_FRAMES * 1_000_000) / 30),
};

function encode(output, source, frames) {
  execFileSync(
    "ffmpeg",
    [
      ..."-v error -y -f lavfi -i".split(" "),
      source,
      "-frames:v",
      String(frames),
      ..."-filter_threads 1 -c:v libx264 -preset ultrafast -tune zerolatency -threads 1".split(" "),
      // One reference and no lookahead keep the encoder itself small.
      "-x264-params",
      "ref=1:bframes=0:rc-lookahead=0:sync-lookahead=0:keyint=infinite:scenecut=0",
      ..."-pix_fmt yuv420p -f h264".split(" "),
      output,
    ],
    { timeout: 120_000 },
  );
}

/** Rewrites max_num_ref_frames, so the decoder must hold 16 pictures instead of one. */
export function requireSixteenReferences(stream) {
  const start = stream.indexOf(Buffer.from([0, 0, 1, 0x67]));
  if (start < 0) throw new Error("The stream has no sequence parameter set.");
  const from = start + 4;
  const next = stream.indexOf(Buffer.from([0, 0, 1]), from);
  // A start code may have a fourth, leading zero byte.
  const end = stream[next - 1] === 0 ? next - 1 : next;
  const raw = Buffer.from(
    [...stream.subarray(from, end)].filter(
      (byte, i, all) => !(byte === 3 && i > 1 && all[i - 1] === 0 && all[i - 2] === 0),
    ),
  );
  if (![66, 77].includes(raw[0])) throw new Error("Unexpected H.264 profile.");
  const bits = [...raw].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  let at = 24;
  const ue = () => {
    const zeros = bits.indexOf("1", at) - at;
    const value = parseInt(bits.slice(at + zeros, at + 2 * zeros + 1), 2) - 1;
    at += 2 * zeros + 1;
    return value;
  };
  ue(); // seq_parameter_set_id
  ue(); // log2_max_frame_num_minus4
  const orderType = ue();
  if (orderType === 0) ue();
  else if (orderType !== 2) throw new Error("Unexpected picture order type.");
  const before = at;
  ue(); // max_num_ref_frames
  // The payload ends at its last set bit (rbsp_trailing_bits); ue(16) is 000010001.
  const body = bits.slice(0, before) + "000010001" + bits.slice(at, bits.lastIndexOf("1") + 1);
  const padded = body.padEnd(Math.ceil(body.length / 8) * 8, "0");
  const escaped = [];
  for (const chunk of padded.match(/.{8}/g)) {
    const byte = parseInt(chunk, 2);
    if (byte <= 3 && escaped.at(-1) === 0 && escaped.at(-2) === 0) escaped.push(3);
    escaped.push(byte);
  }
  return Buffer.concat([stream.subarray(0, from), Buffer.from(escaped), stream.subarray(end)]);
}

/** Writes bomb.mp4 and an ordinary normal.mp4; needs a host FFmpeg with libx264. */
export function createMediaBomb(directory) {
  const temporary = mkdtempSync(path.join(directory, "bomb-"));
  try {
    const file = (name) => path.join(temporary, name);
    encode(file("normal.h264"), "testsrc2=size=320x180:rate=30", NORMAL_FRAMES);
    encode(file("huge.h264"), `color=black:size=${HUGE_SIDE}x${HUGE_SIDE}:rate=30`, HUGE_FRAMES);
    const huge = requireSixteenReferences(readFileSync(file("huge.h264")));
    writeFileSync(file("bomb.h264"), Buffer.concat([readFileSync(file("normal.h264")), huge]));
    const mux = (input, output) =>
      execFileSync("ffmpeg", [
        ..."-v error -y -r 30 -f h264 -i".split(" "),
        input,
        ..."-c copy -movflags +faststart".split(" "),
        output,
      ]);
    mux(file("bomb.h264"), path.join(directory, "bomb.mp4"));
    mux(file("normal.h264"), path.join(directory, "normal.mp4"));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
if (process.argv[1] === import.meta.filename) {
  mkdirSync(process.argv[2], { recursive: true });
  createMediaBomb(process.argv[2]);
}
