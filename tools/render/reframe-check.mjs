/** US-310, US-311: a landscape source with a moving subject, and pixel checks of its reframed and
 * zoomed renders. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const FRAMES = 90;
const SUBJECT = { width: 220, height: 280, y: 300 };
/** Left edge of the subject, at up to 330 px/s: a brisk walk, below the maximum pan speed. FFmpeg
 * evaluates the same expression. The result is even, because 4:2:0 video cannot place odd ones. */
const left = (n) => 2 * Math.trunc(425 + 275 * Math.sin(0.02 * n));
const LEFT = "2*trunc(425+275*sin(0.02*n))";

/** White subject on dark gray, with sound. Returns the track a detector would report for it. */
export function createReframeSource(file) {
  const { width, height, y } = SUBJECT;
  execFileSync("ffmpeg", [
    ...["-v", "error", "-y"],
    ...["-f", "lavfi", "-i", "color=0x404040:s=1920x1080:r=30:d=3"],
    ...["-f", "lavfi", "-i", `color=white:s=${width}x${height}:r=30:d=3`],
    ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:d=3"],
    ...["-filter_complex", `[0:v][1:v]overlay=x='${LEFT}':y=${y}:eval=frame[v];[2:a]volume=2[a]`],
    ...["-map", "[v]", "-map", "[a]", "-frames:v", String(FRAMES), "-ac", "2", "-c:a", "aac"],
    ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"],
    ...["-threads", "1", file],
  ]);
  return {
    size: [1920, 1080],
    track: {
      schemaVersion: "1.0.0",
      sourceDurationUs: String((FRAMES * 1000000) / 30),
      width: 1920,
      height: 1080,
      producer: { name: "synthetic", version: "1.0.0" },
      segments: [
        {
          startUs: "0",
          endUs: String((FRAMES * 1000000) / 30),
          observations: Array.from({ length: FRAMES }, (_, n) => ({
            atUs: String(Math.round((n * 1000000) / 30)),
            // Fixed pseudo-random detector noise of up to 10 px.
            x: left(n) + ((n * 7919) % 21) - 10,
            y,
            width,
            height,
            confidence: 0.9,
          })),
        },
      ],
    },
  };
}
/** Decoded frames at a quarter of 1080x1920, as one luminance byte per pixel. */
function* frames(file) {
  const [width, height] = [270, 480],
    raw = execFileSync(
      "ffmpeg",
      [
        ...["-v", "error", "-i", file, "-vf", `scale=${width}:${height}`],
        ...["-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
      ],
      { maxBuffer: 256 * 1024 * 1024 },
    ),
    size = width * height * 3;
  for (let at = 0; at < raw.length; at += size)
    yield { width, height, value: (x, y) => raw[at + 3 * (y * width + x)] };
}
/** Whole subject visible in at least 95% of the frames, at the size of a full-height crop. */
export function verifyTrackedReframe(file) {
  const scale = 480 / 1080,
    row = Math.round((SUBJECT.y + SUBJECT.height / 2) * scale),
    expected = SUBJECT.width * scale;
  let inside = 0,
    total = 0;
  for (const { width, value } of frames(file)) {
    total++;
    let bright = 0;
    for (let x = 0; x < width; x++) if (value(x, row) > 160) bright++;
    // Touching the edge would mean that part of the subject can be outside.
    if (Math.abs(bright - expected) <= 2 && value(0, row) < 160 && value(width - 1, row) < 160)
      inside++;
  }
  assert.ok(total > 0);
  assert.ok(inside / total >= 0.95, `Subject inside in only ${inside} of ${total} frames`);
  return { framesWithWholeSubject: inside, frames: total };
}
/** The whole source in the middle, and its dimmed copy instead of the background around it. */
export function verifyBlurredReframe(file) {
  let total = 0;
  for (const { width, height, value } of frames(file)) {
    total++;
    // Away from the subject, whose blurred copy is brighter than the source background.
    const [middle, above, below] = [240, 20, height - 20].map((y) => value(width - 5, y));
    assert.ok(Math.abs(middle - 64) <= 6, `picture ${middle}`);
    for (const v of [above, below]) assert.ok(v >= 25 && v < 50, `backdrop ${v}`);
  }
  assert.ok(total > 0);
  return { frames: total };
}
const show = (value) => JSON.stringify(value);
/** The box of the caption and the brightest value in it. Nothing else in the picture is black, and
 * the gray text is darker than the subject. */
function captionBox({ width, height, value }) {
  const box = { left: width, right: -1, top: height, bottom: -1, text: 0 };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (value(x, y) < 30) {
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y);
      }
  for (let y = box.top; y <= box.bottom; y++)
    for (let x = box.left; x <= box.right; x++) box.text = Math.max(box.text, value(x, y));
  return box;
}
/** US-311: the whole subject in every frame, at the size of the crop before and after the zoom, at
 * the planned size while it holds, and between the two while it moves. The caption is there all
 * the time, and keeps its place and size. */
export function verifyTrackedZoom(file, zoom) {
  const [start, end, easeIn, easeOut] = [
      zoom.startUs,
      zoom.endUs,
      zoom.easeInUs,
      zoom.easeOutUs,
    ].map(Number),
    peak = 1e6 / zoom.window.size,
    base = (SUBJECT.width * 480) / 1080,
    seen = { outside: 0, moving: 0, held: 0 };
  let caption = null;
  assert.ok(peak > 1.2, `The zoom is only ${peak}x`);
  let n = 0;
  for (const frame of frames(file)) {
    const { width, height, value } = frame,
      at = (n * 1000000) / 30,
      box = captionBox(frame);
    caption ??= box;
    assert.ok(box.right - box.left > 40 && box.text > 100, `no caption in ${n}: ${show(box)}`);
    for (const side of ["left", "right", "top", "bottom"])
      assert.ok(Math.abs(box[side] - caption[side]) <= 1, `caption moved in ${n}: ${show(box)}`);
    let [left, right, top, bottom] = [width, -1, height, -1];
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (value(x, y) > 160) {
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
    assert.ok(left > 0 && right < width - 1 && top > 0 && bottom < height - 1, `cropped in ${n}`);
    const scale = (right - left + 1) / base,
      phase =
        at < start || at >= end
          ? "outside"
          : at >= start + easeIn && at < end - easeOut
            ? "held"
            : "moving";
    // Two and a half pixels of the subject, which is about 98 pixels wide.
    const [low, high] = { outside: [1, 1], held: [peak, peak], moving: [1, peak] }[phase];
    assert.ok(scale >= low - 0.025 && scale <= high + 0.025, `${phase} frame ${n}: ${scale}x`);
    seen[phase]++;
    n++;
  }
  assert.ok(Object.values(seen).every((count) => count > 0));
  return { frames: n, peak, ...seen, caption };
}
