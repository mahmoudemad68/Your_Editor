import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { validateOutput } from "./probe-output.js";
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
let work: string, good: string, bytes: Buffer;
let packets: { pos: number; size: number }[];

before(async () => {
  work = await mkdtemp(path.join(tmpdir(), "render-verify-decode-"));
  good = path.join(work, "good.mp4");
  execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=30000/1001"],
      ...["-frames:v", String(FRAMES), "-c:v", "libx264", "-threads", "1", "-bf", "2"],
      ...["-pix_fmt", "yuv420p", "-video_track_timescale", "30000", "-movflags", "+faststart"],
      good,
    ],
    { timeout: 15000 },
  );
  bytes = await readFile(good);
  packets = (
    JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-select_streams", "v:0", "-show_packets", "-of", "json", good],
        { encoding: "utf8", timeout: 10000 },
      ),
    ) as { packets: { pos: string; size: string }[] }
  ).packets.map((p) => ({ pos: Number(p.pos), size: Number(p.size) }));
  assert.equal(packets.length, FRAMES);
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
    /frame count does not match/,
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
      /frame count does not match/,
      name,
    );
});

test("corrupt frame data fails the decode", async () => {
  const data = Buffer.from(bytes);
  for (const p of packets) data.fill(0, p.pos, p.pos + p.size);
  await assert.rejects(validateOutput(await damaged("corrupt.mp4", data), input));
});

test("a contract one frame away from the file is rejected", async () => {
  for (const durationInFrames of [FRAMES - 1, FRAMES + 1])
    await assert.rejects(validateOutput(good, { ...input, durationInFrames }));
});
