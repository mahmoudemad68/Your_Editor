/**
 * Measures where the first frame that the proxy shows falls on the timeline of the ASR audio.
 *
 * FFmpeg subtracts one start time from every stream of an input. The proxy preset then resets its
 * first frame to zero, and the ASR preset keeps the audio where it is. So proxy time zero is the
 * time of the first decoded frame after that subtraction, and nothing else in the file states it.
 * The decode below normalizes and selects the input as both presets do.
 */
import { localMediaPath } from "./ffmpeg-builder.js";
import { sandboxDecodeInput } from "./ffmpeg-sandbox.js";
import { MAX_INDEXED_FRAMES } from "./frame-decodes.js";

/** Times on the ASR timeline, in microseconds. `endUs` is the end of the last real frame. */
export interface PictureTiming {
  readonly originUs: bigint;
  readonly endUs: bigint;
}

/** The two measurements may differ by the rounding of the container's start time. */
const AGREEMENT_US = 1_000n;
const PROXY_FRAME_US = 33_333n;

/** Prints the time of the first decoded frame: `<ticks> <timebase>`. No frame is written. */
export function buildSandboxFirstFrameArgs(
  filePath: string,
  demuxer: "mov" | "matroska",
): readonly string[] {
  localMediaPath(filePath);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-xerror",
    "-err_detect",
    "explode",
    ...sandboxDecodeInput(demuxer),
    "-i",
    filePath,
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-frames:v",
    "1",
    "-fps_mode",
    "passthrough",
    "-vf",
    "scale=16:16",
    "-filter_threads",
    "1",
    "-c:v",
    "rawvideo",
    "-stats_enc_pre:v",
    "pipe:1",
    "-stats_enc_pre_fmt:v",
    "{ptsi} {tbi}",
    "-f",
    "null",
    "-",
  ];
}

/** Lists the packets of the same video stream, without decoding. */
export function buildSandboxPacketTimesArgs(
  filePath: string,
  demuxer: "mov" | "matroska",
): readonly string[] {
  localMediaPath(filePath);
  return [
    "-v",
    "error",
    ...sandboxDecodeInput(demuxer),
    "-select_streams",
    "v:0",
    "-show_entries",
    "packet=pts,duration,flags:stream=time_base:format=start_time",
    "-of",
    "compact=p=1:nk=0",
    "-i",
    filePath,
  ];
}

/**
 * Null when the file does not prove the times: a packet without a time, a picture that starts
 * before the timeline, or a decoder and a container that disagree about the first frame.
 */
export function readPictureTiming(firstFrame: string, packets: string): PictureTiming | null {
  const decoded = /^(-?\d{1,18}) (\d{1,9})\/(\d{1,9})$/.exec(firstFrame.trim());
  if (decoded === null) return null;
  const [ticks, numerator, denominator] = decoded.slice(1, 4).map(BigInt) as [
    bigint,
    bigint,
    bigint,
  ];
  if (ticks < 0n || numerator === 0n || denominator === 0n) return null;
  const originUs = rounded(ticks * numerator * 1_000_000n, denominator);

  let first: bigint | null = null,
    last: bigint | null = null,
    end = 0n,
    count = 0,
    base: readonly [bigint, bigint] | null = null,
    startUs: bigint | null = null;
  for (const line of packets.split("\n")) {
    const [section, ...entries] = line.trim().split("|");
    const fields = new Map(entries.map((entry) => entry.split("=", 2) as [string, string]));
    if (section === "packet") {
      if (++count > MAX_INDEXED_FRAMES) return null;
      // An edit list drops these frames, in the presets too.
      if (fields.get("flags")?.includes("D") === true) continue;
      const pts = integer(fields.get("pts"));
      if (pts === null) return null;
      if (first === null || pts < first) first = pts;
      if (last === null || pts > last) {
        last = pts;
        end = integer(fields.get("duration")) ?? 0n;
        if (end < 0n) return null;
      }
    } else if (section === "stream") {
      const match = /^(\d{1,9})\/(\d{1,9})$/.exec(fields.get("time_base") ?? "");
      if (match === null || BigInt(match[2]!) === 0n) return null;
      base = [BigInt(match[1]!), BigInt(match[2]!)];
    } else if (section === "format") {
      const match = /^(-?)(\d{1,12})\.(\d{6})$/.exec(fields.get("start_time") ?? "");
      if (match === null) return null;
      startUs = BigInt(`${match[1]}${match[2]}${match[3]}`);
    }
  }
  if (first === null || last === null || base === null || startUs === null) return null;
  const micros = (value: bigint) => rounded(value * base[0] * 1_000_000n, base[1]);
  const declared = micros(first) - startUs;
  const difference = declared > originUs ? declared - originUs : originUs - declared;
  if (difference > AGREEMENT_US) return null;
  // Exact until the last step, so that a picture as long as its file is not a microsecond shorter.
  const at = (packetTicks: bigint) =>
    rounded(
      (ticks * numerator * base[1] + packetTicks * base[0] * denominator) * 1_000_000n,
      denominator * base[1],
    );
  // The proxy shows its last frame for one frame of its own rate, even if the source's is shorter.
  const lastFrame = at(last - first) + PROXY_FRAME_US,
    pictureEnd = at(last - first + end);
  return { originUs, endUs: pictureEnd > lastFrame ? pictureEnd : lastFrame };
}

function integer(value: string | undefined): bigint | null {
  return value !== undefined && /^-?\d{1,18}$/.test(value) ? BigInt(value) : null;
}

function rounded(numerator: bigint, denominator: bigint): bigint {
  const sign = numerator < 0n ? -1n : 1n;
  return (sign * (2n * sign * numerator + denominator)) / (2n * denominator);
}
