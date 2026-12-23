/** Compares screenshots of the in-browser preview (US-418) with the exported file. */
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

/** Both pictures are compared at this size, so the preview's size on the page does not matter. */
export const WIDTH = 160;
export const HEIGHT = 90;
const TILE = 10;
/**
 * The visual regression threshold: the largest mean absolute RGB difference (0–255) of any 10 × 10
 * tile. The worst tile counts, because a mean over the whole frame hides a small wrong area. It
 * leaves room for two lossy encodes (the 540p proxy and the export) and for the resampling.
 */
export const FRAME_THRESHOLD = 20;

function pixels(file, filter = "") {
  const picture = execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-i", file, "-frames:v", "1"],
      ...["-vf", `${filter}scale=${WIDTH}:${HEIGHT}:flags=area`],
      ...["-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    ],
    { maxBuffer: WIDTH * HEIGHT * 3 + 1024 },
  );
  assert.equal(picture.length, WIDTH * HEIGHT * 3, "FFmpeg returned no complete frame");
  return picture;
}

/** The worst tile of two rgb24 pictures. */
export function frameDifference(a, b) {
  const columns = WIDTH / TILE;
  const tiles = new Float64Array(columns * (HEIGHT / TILE));
  for (let i = 0; i < a.length; i += 1) {
    const pixel = Math.floor(i / 3);
    const column = Math.floor((pixel % WIDTH) / TILE);
    tiles[Math.floor(pixel / WIDTH / TILE) * columns + column] += Math.abs(a[i] - b[i]);
  }
  return Math.max(...tiles) / (TILE * TILE * 3);
}

/** `screenshot(frame)` names the picture of the preview at that frame of the export. */
export function comparePreviewFrames(exported, frames, screenshot) {
  const rendered = new Map(
    frames.map((frame) => [frame, pixels(exported, `select=eq(n\\,${frame}),`)]),
  );
  return frames.map((frame) => {
    const shown = pixels(screenshot(frame));
    const difference = frameDifference(shown, rendered.get(frame));
    assert.ok(difference <= FRAME_THRESHOLD, `preview frame ${frame} differs by ${difference}`);
    // The comparison must be able to fail: each preview frame has to reject another sampled frame.
    // Frame 0 is the empty start of the timeline, which every picture rejects, so it proves nothing.
    const wrongFrameDifference = Math.max(
      ...frames
        .filter((other) => other !== frame && other !== 0)
        .map((other) => frameDifference(shown, rendered.get(other))),
    );
    assert.ok(wrongFrameDifference > FRAME_THRESHOLD, `preview frame ${frame} matches every frame`);
    return {
      frame,
      difference: Number(difference.toFixed(2)),
      wrongFrameDifference: Number(wrongFrameDifference.toFixed(2)),
    };
  });
}
