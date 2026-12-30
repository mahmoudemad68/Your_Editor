import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import {
  FRAME_THRESHOLD,
  HEIGHT,
  WIDTH,
  frameDifference,
} from "../../tools/render/preview-frames.mjs";

const grey = () => Buffer.alloc(WIDTH * HEIGHT * 3, 128);

test("the preview comparison accepts encoder noise and rejects one small wrong area", () => {
  const noisy = grey().map((value, i) => value + (i % 2 ? 6 : -6));
  assert.equal(frameDifference(grey(), noisy), 6);
  const wrong = grey();
  // An 8 x 8 area, 0.4% of the picture. A mean over the whole frame would be below 1.
  for (let y = 41; y < 49; y += 1) wrong.fill(0, (y * WIDTH + 81) * 3, (y * WIDTH + 89) * 3);
  assert.ok(frameDifference(grey(), wrong) > FRAME_THRESHOLD);
});
