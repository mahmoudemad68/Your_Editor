/** US-425: perceptual comparison of two decoded frames. No file here knows about baselines. */
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";

/**
 * Limits that separate a changed picture from another encoder run. docs/testing/visual-regression.md
 * has the measurements behind them. Distances are between 0 (same) and 1 (black against white).
 */
export const LIMITS = Object.freeze({
  /** A pixel has changed when its color moved further than this. */
  pixel: 0.15,
  /** So many changed pixels fail a frame, as a share of its shorter side: part of a thin line. */
  lineShare: 0.25,
  /** The mean color of a block of `blockSize` pixels may move this far. It shows a faint change
   * of an area, which no single pixel shows. */
  block: 0.05,
  blockSize: 8,
});

const run = (args, options) =>
  execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-threads", "1", ...args], {
    timeout: 60_000,
    ...options,
  });

/** Size and exact frame rate of the video stream; an image has the rate of the image reader. */
export function probePicture(file) {
  const { streams } = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        ...["-v", "error", "-select_streams", "v:0"],
        ...["-show_entries", "stream=width,height,avg_frame_rate", "-of", "json", file],
      ],
      { encoding: "utf8", timeout: 10_000 },
    ),
  );
  assert.equal(streams.length, 1, `${file} has no video stream`);
  const [numerator, denominator] = streams[0].avg_frame_rate.split("/").map(BigInt);
  return { width: streams[0].width, height: streams[0].height, rate: { numerator, denominator } };
}

/** The frame on screen at an integer microsecond: the last one whose rounded start (ADR-008,
 * `frameTime` of the domain) is not later. */
export function frameAt(atUs, { numerator, denominator }) {
  const time = BigInt(atUs);
  assert.ok(time >= 0n, "A frame time cannot be negative");
  const scale = 2_000_000n * denominator;
  return ((2n * time + 1n) * numerator + scale - 1n) / scale - 1n;
}

/** One decoded frame as packed RGB bytes. */
export function readFrame(file, { width, height }, frame = 0n) {
  const bytes = run(
    [
      ...["-i", file, "-map", "0:v:0", "-vf"],
      `select=eq(n\\,${frame}),scale=flags=accurate_rnd+full_chroma_int+bitexact`,
      ...["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    ],
    { maxBuffer: width * height * 3 + 1024 },
  );
  assert.equal(bytes.length, width * height * 3, `${file} has no frame ${frame}`);
  return { width, height, bytes };
}

export function writePng(file, { width, height, bytes }) {
  run(
    [
      ...["-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-i", "pipe:0"],
      ...["-frames:v", "1", "-pred", "mixed", "-compression_level", "9", "-bitexact", file],
    ],
    { input: bytes },
  );
}

/** Frames of one size side by side, and the parts of such a picture. */
export function joinFrames(frames) {
  const [{ width, height }] = frames,
    bytes = Buffer.alloc(width * frames.length * height * 3);
  frames.forEach((frame, index) => {
    assert.deepEqual([frame.width, frame.height], [width, height]);
    for (let y = 0; y < height; y++)
      frame.bytes.copy(
        bytes,
        (y * frames.length + index) * width * 3,
        y * width * 3,
        (y + 1) * width * 3,
      );
  });
  return { width: width * frames.length, height, bytes };
}
export function splitFrames({ width, height, bytes }, count) {
  assert.equal(width % count, 0, "A joined picture must hold whole frames");
  const part = width / count;
  return Array.from({ length: count }, (_, index) => {
    const frame = Buffer.alloc(part * height * 3);
    for (let y = 0; y < height; y++)
      bytes.copy(
        frame,
        y * part * 3,
        (y * width + index * part) * 3,
        (y * width + (index + 1) * part) * 3,
      );
    return { width: part, height, bytes: frame };
  });
}

/**
 * Distance of two colors in YIQ, which weighs brightness above hue as the eye does (Kotsarenko and
 * Ramos, 2010; the metric of pixelmatch).
 */
function distance(red, green, blue) {
  const y = red * 0.29889531 + green * 0.58662247 + blue * 0.11448223,
    i = red * 0.59597799 - green * 0.2741761 - blue * 0.32180189,
    q = red * 0.21147017 - green * 0.52261711 + blue * 0.31114694;
  return Math.sqrt((0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q) / 32857);
}

/** Compares two frames of one size. `picture` shows the changed parts on a faded original. */
export function compareFrames(expected, actual) {
  const { width, height } = expected;
  if (actual.width !== width || actual.height !== height)
    return {
      passed: false,
      reason: `size ${actual.width}x${actual.height} instead of ${width}x${height}`,
    };
  const { blockSize } = LIMITS,
    columns = Math.ceil(width / blockSize),
    blocks = Array.from({ length: columns * Math.ceil(height / blockSize) }, () => [0, 0, 0, 0]),
    changed = new Uint8Array(width * height);
  let changedPixels = 0,
    largestPixel = 0;
  for (let y = 0, at = 0; y < height; y++)
    for (let x = 0; x < width; x++, at++) {
      const block = blocks[Math.floor(y / blockSize) * columns + Math.floor(x / blockSize)],
        delta = [0, 1, 2].map((c) => actual.bytes[at * 3 + c] - expected.bytes[at * 3 + c]),
        pixel = distance(...delta);
      delta.forEach((value, c) => (block[c] += value));
      block[3]++;
      largestPixel = Math.max(largestPixel, pixel);
      if (pixel > LIMITS.pixel) {
        changed[at] = 1;
        changedPixels++;
      }
    }
  const shift = blocks.map(([red, green, blue, count]) =>
      distance(red / count, green / count, blue / count),
    ),
    largestBlock = shift.reduce((a, b) => Math.max(a, b), 0),
    pixelLimit = Math.ceil(Math.min(width, height) * LIMITS.lineShare);
  const passed = changedPixels < pixelLimit && largestBlock <= LIMITS.block;
  return {
    passed,
    changedPixels,
    pixelLimit,
    largestPixel,
    largestBlock,
    ...(passed ? {} : { picture: highlight(expected, changed, shift, columns) }),
  };
}

/** Changed pixels in red and shifted blocks in orange, on a pale gray copy of the expected frame. */
function highlight({ width, height, bytes }, changed, shift, columns) {
  const out = Buffer.alloc(bytes.length);
  for (let y = 0, at = 0; y < height; y++)
    for (let x = 0; x < width; x++, at++) {
      const block = Math.floor(y / LIMITS.blockSize) * columns + Math.floor(x / LIMITS.blockSize),
        gray =
          191 +
          Math.round(
            (bytes[at * 3] * 0.3 + bytes[at * 3 + 1] * 0.59 + bytes[at * 3 + 2] * 0.11) / 4,
          );
      out.set(
        changed[at]
          ? [255, 0, 0]
          : shift[block] > LIMITS.block
            ? [255, 170, 0]
            : [gray, gray, gray],
        at * 3,
      );
    }
  return { width, height, bytes: out };
}
