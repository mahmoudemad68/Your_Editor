import { expect, it } from "vitest";
import { componentAspectRatio } from "./component-manifest.js";

it("US-401: a frame has one of the supported ratios or none", () => {
  for (const [width, height, ratio] of [
    [1920, 1080, "16:9"],
    [640, 360, "16:9"],
    [1080, 1920, "9:16"],
    [1080, 1080, "1:1"],
    [1440, 1080, null],
    [1920, 1082, null],
  ] as const)
    expect(componentAspectRatio({ width, height })).toBe(ratio);
});
