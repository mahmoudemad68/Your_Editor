import { describe, expect, it } from "vitest";
import {
  isLoudnessTarget,
  isRenderOutputFailure,
  isRenderProfile,
  renderDimensions,
  RENDER_OUTPUT_FAILURES,
} from "./render-profile.js";

describe("render profiles", () => {
  it.each([
    [1080, 1920, 540, 960, 1080, 1920],
    [1920, 1080, 960, 540, 1920, 1080],
    [1080, 1080, 540, 540, 1080, 1080],
    [3840, 2160, 960, 540, 1920, 1080],
    [2160, 3840, 540, 960, 1080, 1920],
    // Odd scaled sides round to an even size instead of failing in the encoder.
    [1080, 1350, 540, 676, 1080, 1350],
    [1284, 2778, 444, 960, 888, 1920],
  ])("fits %ix%i", (width, height, previewW, previewH, finalW, finalH) => {
    expect(renderDimensions({ width, height }, "preview")).toEqual({
      width: previewW,
      height: previewH,
    });
    expect(renderDimensions({ width, height }, "final")).toEqual({
      width: finalW,
      height: finalH,
    });
  });

  it("never upscales and leaves an unprofiled render at its composition size", () => {
    expect(renderDimensions({ width: 320, height: 180 }, "final")).toEqual({
      width: 320,
      height: 180,
    });
    expect(renderDimensions({ width: 3840, height: 2160 })).toEqual({
      width: 3840,
      height: 2160,
    });
  });

  it("always yields even sides inside the profile box", () => {
    for (let width = 2; width <= 4096; width += 62)
      for (let height = 64; height <= 2160; height += 34)
        for (const [profile, short, long] of [
          ["preview", 540, 960],
          ["final", 1080, 1920],
        ] as const) {
          if (width < height / 100) continue;
          const out = renderDimensions({ width, height }, profile);
          expect(out.width % 2 || out.height % 2).toBe(0);
          expect(Math.min(out.width, out.height)).toBeLessThanOrEqual(short);
          expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(long);
        }
  });

  it("rejects sizes it cannot encode", () => {
    for (const width of [0, 3, 1.5, Number.NaN, -2])
      expect(() => renderDimensions({ width, height: 64 }, "final")).toThrow();
    expect(() => renderDimensions({ width: 2, height: 4096 }, "preview")).toThrow(/narrow/);
  });

  it("admits only closed values", () => {
    expect(isRenderProfile("preview") && isRenderProfile("final")).toBe(true);
    for (const value of ["Preview", "4k", "", null, undefined, ["final"], { profile: "final" }])
      expect(isRenderProfile(value)).toBe(false);
    expect(RENDER_OUTPUT_FAILURES.every(isRenderOutputFailure)).toBe(true);
    expect(isRenderOutputFailure("Rendered MP4 does not match /render-work/x")).toBe(false);
  });

  it("accepts only a closed, bounded loudness target", () => {
    const target = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
    expect(isLoudnessTarget(target)).toBe(true);
    for (const value of [
      null,
      [],
      "-14",
      {},
      { ...target, integratedLufs: -4.9 },
      { ...target, integratedLufs: "-14" },
      { ...target, toleranceLu: 0 },
      { ...target, maxTruePeakDbtp: 0.1 },
      { ...target, maxTruePeakDbtp: Number.NaN },
      { ...target, filter: "volume=20" },
      { integratedLufs: -14, toleranceLu: 1 },
    ])
      expect(isLoudnessTarget(value)).toBe(false);
  });
});
