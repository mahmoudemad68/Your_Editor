import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import childProcess, { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RenderOutputFailure } from "@editagent/domain";
import { FfmpegError } from "@editagent/media-core";
import { validateOutput } from "./probe-output.js";
import { parseProgrammeLoudness } from "./output-loudness.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { MAX_OUTPUT_BYTES } from "../application/render-profile.js";
import type { FixtureInput } from "../application/ports.js";

// Every damaged file below keeps an intact MP4 header, so only a real decode of
// the frames can reject it.
const FRAMES = 45;
const input: FixtureInput = {
  schemaVersion: 1,
  renderVersion: "a".repeat(64),
  compositionId: "FixtureV1",
  correlationId: "verify-decode",
  width: 64,
  height: 64,
  frameRate: { numerator: 30000, denominator: 1001 },
  durationInFrames: FRAMES,
  props: { title: "test", background: "#000000" },
};
/** Exactly the composition's length in 48 kHz samples. */
const SAMPLES = 72072;
let work: string, good: string, bytes: Buffer;
let sound: string, soundBytes: Buffer;
type Packet = { pos: number; size: number };
let packets: Packet[], soundPackets: Packet[];

/** The code is the durable failure reason. The message tells apart checks that share a code. */
const refused = (code: RenderOutputFailure, message: RegExp) => (error: unknown) => {
  assert.ok(error instanceof RenderOutputError, `not a RenderOutputError: ${String(error)}`);
  assert.equal(error.code, code);
  assert.match(error.message, message);
  return true;
};
const at = (name: string) => path.join(work, name);
const ffmpeg = (...args: string[]) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { timeout: 15000 });
const packetsOf = (file: string, stream: string): Packet[] =>
  (
    JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-select_streams", stream, "-show_packets", "-of", "json", file],
        { encoding: "utf8", timeout: 10000 },
      ),
    ) as { packets: { pos: string; size: string }[] }
  ).packets.map((p) => ({ pos: Number(p.pos), size: Number(p.size) }));

before(async () => {
  work = await mkdtemp(path.join(tmpdir(), "render-verify-decode-"));
  good = at("good.mp4");
  ffmpeg(
    ...["-f", "lavfi", "-i", "testsrc2=s=64x64:r=30000/1001"],
    ...["-frames:v", String(FRAMES), "-c:v", "libx264", "-threads", "1", "-bf", "2"],
    ...["-pix_fmt", "yuv420p", "-video_track_timescale", "30000", "-movflags", "+faststart"],
    good,
  );
  bytes = await readFile(good);
  packets = packetsOf(good, "v:0");
  assert.equal(packets.length, FRAMES);
  sound = at("sound.mp4");
  ffmpeg(
    ...["-i", good, "-f", "lavfi", "-i", "sine=r=48000", "-map", "0:v", "-map", "1:a"],
    ...["-c:v", "copy", "-af", `atrim=end_sample=${SAMPLES}`, "-c:a", "aac", "-ac", "2"],
    ...["-movie_timescale", "48000", sound],
  );
  soundBytes = await readFile(sound);
  soundPackets = packetsOf(sound, "a:0");
});
after(() => rm(work, { recursive: true, force: true }));

async function damaged(name: string, data: Buffer) {
  const file = path.join(work, name);
  await writeFile(file, data);
  return file;
}

test("verification decodes the exact frame count and leaves the output untouched", async () => {
  const verified = await validateOutput(good, input);
  assert.equal(verified.decodedFrames, FRAMES);
  assert.equal(verified.durationUs, "1501500");
  assert.equal(verified.videoDurationUs, "1501500");
  assert.ok((await readFile(good)).equals(bytes));
});

test("one undecodable frame is rejected although the container still declares every frame", async () => {
  const data = Buffer.from(bytes),
    last = packets.at(-1)!;
  data.fill(0, last.pos, last.pos + last.size);
  await assert.rejects(
    validateOutput(await damaged("one-frame.mp4", data), input),
    refused("render_output_duration_invalid", /frame count does not match/),
  );
});

test("a truncated file is rejected by the frame count", async () => {
  const middle = packets[Math.floor(FRAMES / 2)]!;
  for (const [name, end] of [
    ["half.mp4", middle.pos],
    ["last-byte.mp4", bytes.length - 1],
  ] as const)
    await assert.rejects(
      validateOutput(await damaged(name, bytes.subarray(0, end)), input),
      refused("render_output_duration_invalid", /frame count does not match/),
      name,
    );
});

test("corrupt frame data fails the decode", async () => {
  const data = Buffer.from(bytes);
  for (const p of packets) data.fill(0, p.pos, p.pos + p.size);
  await assert.rejects(
    validateOutput(await damaged("corrupt.mp4", data), input),
    refused("render_output_streams_invalid", /cannot be decoded/),
  );
});

test("a contract one frame away from the file is rejected", async () => {
  for (const durationInFrames of [FRAMES - 1, FRAMES + 1]) {
    await assert.rejects(
      validateOutput(good, { ...input, durationInFrames }),
      refused("render_output_duration_invalid", /MP4 does not match its contract/),
    );
    // With sound the container may outlast the picture, so the video clock alone refuses it.
    await assert.rejects(
      validateOutput(sound, { ...input, durationInFrames }, undefined, true),
      refused("render_output_duration_invalid", /video stream timing/),
    );
  }
});

test("a file outside the size limits is refused before it is read", async () => {
  await writeFile(at("empty.mp4"), "");
  await writeFile(at("huge.mp4"), "");
  // Sparse, so it takes no disk space.
  await truncate(at("huge.mp4"), MAX_OUTPUT_BYTES + 1);
  for (const name of ["empty.mp4", "huge.mp4"])
    await assert.rejects(
      validateOutput(at(name), input),
      refused("render_output_size_invalid", /output size/),
      name,
    );
});

test("the wrong container, codec, size or frame rate each has its own code", async () => {
  await writeFile(at("garbage.mp4"), "not a movie");
  await assert.rejects(
    validateOutput(at("garbage.mp4"), input),
    refused("render_output_container_invalid", /cannot be probed/),
  );
  ffmpeg("-i", good, "-c", "copy", at("wrong.mkv"));
  ffmpeg("-i", good, "-c:v", "mpeg4", at("mpeg4.mp4"));
  for (const [file, change, code] of [
    [at("wrong.mkv"), {}, "render_output_container_invalid"],
    [at("mpeg4.mp4"), {}, "render_output_streams_invalid"],
    [good, { width: 66 }, "render_output_resolution_invalid"],
    [good, { height: 66 }, "render_output_resolution_invalid"],
    [good, { frameRate: { numerator: 30, denominator: 1 } }, "render_output_frame_rate_invalid"],
  ] as const)
    await assert.rejects(
      validateOutput(file, { ...input, ...change }),
      refused(code, /MP4 does not match its contract/),
      `${file} ${JSON.stringify(change)}`,
    );
});

test("a second video stream, or sound that breaks the audio contract, is refused as streams", async () => {
  ffmpeg("-i", good, "-map", "0:v", "-map", "0:v", "-c", "copy", at("two-videos.mp4"));
  await assert.rejects(
    validateOutput(at("two-videos.mp4"), input),
    refused("render_output_streams_invalid", /video stream count/),
  );
  for (const [file, expectedAudio] of [
    [good, true],
    [sound, false],
  ] as const)
    await assert.rejects(
      validateOutput(file, input, undefined, expectedAudio),
      refused("render_output_streams_invalid", /audio presence/),
    );
  ffmpeg("-i", sound, "-c:v", "copy", "-c:a", "aac", "-ac", "1", at("mono.mp4"));
  await assert.rejects(
    validateOutput(at("mono.mp4"), input, undefined, true),
    refused("render_output_streams_invalid", /audio stream clock/),
  );
});

test("sound that is too short, too long or partly undecodable is refused", async () => {
  const verified = await validateOutput(sound, input, undefined, true);
  assert.equal(verified.audioSamples, String(SAMPLES));
  // One sample of rounding and one AAC packet of padding are the limits.
  for (const expected of [SAMPLES + 2, SAMPLES - 1024])
    await assert.rejects(
      validateOutput(sound, input, undefined, true, BigInt(expected)),
      refused("render_output_duration_invalid", /audio duration/),
      String(expected),
    );
  const without = async (name: string, lost: Packet[]) => {
    const data = Buffer.from(soundBytes);
    for (const p of lost) data.fill(0, p.pos, p.pos + p.size);
    return damaged(name, data);
  };
  await assert.rejects(
    validateOutput(await without("tail.mp4", soundPackets.slice(-5)), input, undefined, true),
    refused("render_output_duration_invalid", /Decoded audio is incomplete/),
  );
  await assert.rejects(
    validateOutput(await without("noise.mp4", soundPackets), input, undefined, true),
    refused("render_output_streams_invalid", /cannot be decoded/),
  );
});

test("a container that outlasts its checked streams is refused", async () => {
  await writeFile(at("late.srt"), "1\n00:00:00,000 --> 00:00:02,000\nx\n");
  ffmpeg(
    ...["-i", sound, "-i", at("late.srt"), "-map", "0", "-map", "1", "-c", "copy"],
    ...["-c:s", "mov_text", "-movie_timescale", "48000", at("outlasts.mp4")],
  );
  await assert.rejects(
    validateOutput(at("outlasts.mp4"), input, undefined, true),
    refused("render_output_duration_invalid", /does not agree with validated stream clocks/),
  );
});

/** Runs a shell line instead of a tool; "$@" are the arguments the tool would have had. */
async function replacing(tool: "ffmpeg" | "ffprobe", script: string, run: () => Promise<void>) {
  const { spawn } = childProcess;
  const replaced = mock.method(childProcess, "spawn", ((
    command: string,
    args: string[],
    options: childProcess.SpawnOptions,
  ) =>
    command === tool
      ? spawn("/bin/sh", ["-c", script, "sh", ...args], options)
      : spawn(command, args, options)) as typeof spawn);
  try {
    await run();
    assert.ok(replaced.mock.calls.some((call) => call.arguments[0] === tool));
  } finally {
    replaced.mock.restore();
  }
}

test("a file whose duration or stream clocks cannot be read is refused", async () => {
  // Not reproduced with a real file, so ffprobe's answer is changed instead.
  await replacing("ffprobe", `ffprobe "$@" | sed '/"duration"/d'`, () =>
    assert.rejects(
      validateOutput(sound, input, undefined, true),
      refused("render_output_duration_invalid", /MP4 does not match its contract/),
    ),
  );
  await replacing("ffprobe", 'case "$*" in *start_pts*) exit 1;; esac; exec ffprobe "$@"', () =>
    assert.rejects(
      validateOutput(good, input),
      refused("render_output_container_invalid", /cannot be probed/),
    ),
  );
});

test("a decode that ends inside a sample is refused", async () => {
  // FFmpeg writes whole samples for any file, so only a substitute decoder gets here.
  await replacing("ffmpeg", 'ffmpeg "$@" && printf x', () =>
    assert.rejects(
      validateOutput(sound, input, undefined, true),
      refused("render_output_streams_invalid", /Malformed decoded audio/),
    ),
  );
});

test("a killed decoder says nothing about the file and keeps its own error", async () => {
  await replacing("ffmpeg", "kill -9 $$", () =>
    assert.rejects(
      validateOutput(good, input),
      (error: unknown) =>
        error instanceof FfmpegError && error.code === "exit" && error.exitCode === null,
    ),
  );
});

test("a decode without a loudness summary is refused", () => {
  // FFmpeg prints the summary when it exits cleanly, so the parser is called directly.
  assert.throws(
    () => parseProgrammeLoudness("no summary here", BigInt(SAMPLES)),
    refused("render_output_loudness_invalid", /could not be measured/),
  );
});
