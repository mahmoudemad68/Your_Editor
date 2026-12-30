import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { comparePreviewFrames } from "../../tools/render/preview-frames.mjs";
import {
  capturePreviewFrames,
  previewTimes,
} from "../../apps/web/graduation-demo/preview-frames.mjs";
import {
  capturePlayer,
  renderTimeline,
  savedTimeline,
  withPlayer,
} from "./support/preview-parity.mjs";

const mediaRequire = createRequire(
  new URL("../../workers/render-worker/package.json", import.meta.url),
);
const { buildDerivativePreset } = mediaRequire("@editagent/media-core");

const WIDTH = 640;
const HEIGHT = 360;
const BITS = 8;
const BAR = WIDTH / BITS;

/** A picture that shows `n` as eight black or white bars. */
function numbered(n) {
  const row = Buffer.alloc(WIDTH);
  for (let bit = 0; bit < BITS; bit += 1)
    row.fill((n >> (BITS - 1 - bit)) & 1 ? 235 : 16, bit * BAR, (bit + 1) * BAR);
  return Buffer.concat(Array.from({ length: HEIGHT }, () => row));
}

/** Encodes pictures that show the given numbers. */
function encode(numbers, output) {
  execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray"],
      ...["-s", `${WIDTH}x${HEIGHT}`, ...output],
    ],
    { input: Buffer.concat(numbers.map(numbered)) },
  );
}

/** A four second original whose frame `n` shows `n`, and the picture proxy the worker makes. */
function originalAndProxy(work, fps) {
  const original = path.join(work, "original.mp4"),
    proxy = path.join(work, "proxy.mp4");
  encode(
    Array.from({ length: 4 * fps }, (_, n) => n),
    ["-r", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", original],
  );
  const preset = { variant: "proxy", parameters: { sourceDurationUs: "4000000" } };
  execFileSync("ffmpeg", buildDerivativePreset(original, proxy, preset));
  return { original, proxy };
}

/** The number that a picture shows. */
function numberIn(file, filter = "") {
  const picture = execFileSync("ffmpeg", [
    ...["-v", "error", "-i", file, "-frames:v", "1"],
    ...["-vf", `${filter}scale=${BITS}:1:flags=area`],
    ...["-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"],
  ]);
  return [...picture].reduce((value, bar) => value * 2 + (bar > 128 ? 1 : 0), 0);
}

async function workspace(t) {
  const work = await realpath(await mkdtemp(path.join(tmpdir(), "frame-identity-")));
  t.after(() => rm(work, { recursive: true, force: true }));
  return { work, screenshot: (frame) => path.join(work, `preview-${frame}.png`) };
}

// Each timeline has an uncut start, a trim to a source frame whose time canonical microseconds round
// down, and one to a frame whose time they round up or hold exactly. `expected` maps timeline
// frames to source frames. It has the last frame before and the first ones after both cuts.
for (const { fps, sourceFps = fps, cuts, expected } of [
  {
    fps: 30,
    cuts: [
      [0, 0, 1_500_000],
      [1_500_000, 1_833_333, 2_833_333],
      [2_500_000, 666_667, 1_166_667],
    ],
    expected: [
      ...[0, 1, 2, 5, 44].map((frame) => [frame, frame]),
      ...[45, 46, 47, 70, 74].map((frame) => [frame, frame + 10]),
      ...[75, 76, 77, 89].map((frame) => [frame, frame - 55]),
    ],
  },
  // The proxy always has 30 fps, so here and below its frames and the original's are not the same.
  {
    fps: 25,
    cuts: [
      [0, 0, 1_000_000],
      [1_000_000, 1_480_000, 2_480_000],
      [2_000_000, 520_000, 1_000_000],
    ],
    expected: [
      ...[0, 3, 4, 24].map((frame) => [frame, frame]),
      ...[25, 26, 27, 28, 29, 49].map((frame) => [frame, frame + 12]),
      ...[50, 51, 53, 61].map((frame) => [frame, frame - 37]),
    ],
  },
  // A 25 fps source in a 30 fps timeline: each source frame stays for one or two timeline frames.
  {
    fps: 30,
    sourceFps: 25,
    cuts: [
      [0, 0, 1_000_000],
      [1_000_000, 1_480_000, 2_480_000],
    ],
    expected: [
      ...[0, 1, 2, 3, 4, 5, 20, 29].map((frame) => [frame, Math.floor((frame * 5) / 6)]),
      ...[30, 31, 32, 33, 34, 35, 59].map((frame) => [frame, 37 + Math.floor((frame - 30) / 1.2)]),
    ],
  },
])
  test(`the paused Player and the render show the same numbered frame of a ${sourceFps} fps source at ${fps} fps`, async (t) => {
    const { work, screenshot } = await workspace(t);
    const { original, proxy } = originalAndProxy(work, sourceFps);
    const timeline = savedTimeline({ cuts, fps });
    const frames = expected.map(([frame]) => frame);
    const output = path.join(work, "render.mp4");
    await capturePlayer(timeline, proxy, frames, screenshot, sourceFps);
    await renderTimeline(timeline, original, work, output);
    const shown = (read) => Object.fromEntries(frames.map((frame) => [frame, read(frame)]));
    const numbers = Object.fromEntries(expected);
    assert.deepEqual(
      {
        preview: shown((frame) => numberIn(screenshot(frame))),
        render: shown((frame) => numberIn(output, `select=eq(n\\,${frame}),`)),
      },
      { preview: numbers, render: numbers },
    );
    for (const row of comparePreviewFrames(output, frames, screenshot))
      t.diagnostic(JSON.stringify(row));
  });

// The graduation demo itself needs every production service. This runs its capture and comparison on
// the same kind of edit: a 25 fps source that is trimmed and split in place, after an empty start.
test("the graduation demo captures the frames that the render shows", async (t) => {
  const { work, screenshot } = await workspace(t);
  const { original, proxy } = originalAndProxy(work, 25);
  const timeline = savedTimeline({
    fps: 25,
    cuts: [
      [200_000, 200_000, 2_000_000],
      [2_000_000, 2_000_000, 3_800_000],
    ],
  });
  const videoTime = previewTimes(timeline, { numerator: "25", denominator: "1" });
  assert.equal(videoTime(4), null);
  // Source frame 10 is frame 12 of the 30 fps proxy.
  assert.ok(Math.abs(videoTime(10) - 12.5 / 30) < 1e-9);
  const frames = [0, 10, 30, 50, 80];
  await withPlayer(timeline, proxy, 25, (page) =>
    capturePreviewFrames(page, frames, videoTime, screenshot),
  );
  const output = path.join(work, "render.mp4");
  await renderTimeline(timeline, original, work, output);
  for (const frame of frames) assert.equal(numberIn(screenshot(frame)), frame);
  for (const row of comparePreviewFrames(output, frames, screenshot))
    t.diagnostic(JSON.stringify(row));
  const wrong = (frame) => screenshot(frame === 30 ? 50 : frame);
  assert.throws(() => comparePreviewFrames(output, frames, wrong), /frame 30 differs by/);
});

test("the Player draws a still picture as the render does", async (t) => {
  const { work, screenshot } = await workspace(t);
  const still = path.join(work, "still.png");
  encode([0b10110010], ["-i", "pipe:0", "-frames:v", "1", still]);
  const timeline = savedTimeline({ kind: "image", cuts: [[0, 0, 1_000_000]] });
  const output = path.join(work, "render.mp4");
  await capturePlayer(timeline, still, [0, 20], screenshot);
  await renderTimeline(timeline, still, work, output);
  for (const frame of [0, 20]) {
    assert.equal(numberIn(screenshot(frame)), 0b10110010);
    assert.equal(numberIn(output, `select=eq(n\\,${frame}),`), 0b10110010);
  }
});
