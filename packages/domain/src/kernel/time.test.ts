import assert from "node:assert/strict";
import { test } from "vitest";
import { firstFrameFrom, frameIndex, frameRate, frameTime, microseconds } from "./time.js";

test("microseconds accepts a non-negative integer", () => {
  assert.equal(microseconds(1500n), 1500n);
  assert.equal(microseconds("0"), 0n);
  assert.equal(microseconds("1500"), 1500n);
});

test("microseconds rejects negative and non-canonical values", () => {
  assert.throws(() => microseconds(-1n), RangeError);
  assert.throws(() => microseconds("01"), RangeError);
  assert.throws(() => microseconds("1.5"), RangeError);
  assert.throws(() => microseconds("-1"), RangeError);
});

test("frame rate and frame index stay on integers", () => {
  assert.deepEqual(frameRate(24000n, 1001n), { numerator: 24000n, denominator: 1001n });
  assert.equal(frameIndex(0n), 0n);
  assert.throws(() => frameRate(0n, 1n), RangeError);
  assert.throws(() => frameIndex(-1n), RangeError);
});

test("the first frame from a time inverts the rounded frame clock", () => {
  for (const rate of [
    frameRate(24n, 1n),
    frameRate(25n, 1n),
    frameRate(30n, 1n),
    frameRate(60n, 1n),
    frameRate(24000n, 1001n),
    frameRate(30000n, 1001n),
  ])
    for (const frame of [0n, 1n, 2n, 3n, 1000n, 107999n]) {
      const time = frameTime(frame, rate);
      assert.equal(firstFrameFrom(time, rate), frame);
      assert.equal(firstFrameFrom(time + 1n, rate), frame + 1n);
      if (time > 0n) assert.equal(firstFrameFrom(time - 1n, rate), frame);
    }
  // Frame 2 of 30 fps is at 66666.67 µs, which rounds up.
  assert.equal(firstFrameFrom(66_667n, frameRate(30n, 1n)), 2n);
  assert.throws(() => firstFrameFrom(-1n, frameRate(30n, 1n)), RangeError);
  assert.throws(() => firstFrameFrom(1n, { numerator: 0n, denominator: 1n }), RangeError);
});
