import { renderDimensions } from "@editagent/domain";
import type { CutEncoder } from "@editagent/media-core";
import type { RenderInput } from "./ports.js";
import { compositionTiming } from "@editagent/composition";

export const MAX_OUTPUT_BYTES = 1073741824;
/** Final bitrate ceiling, about what the major platforms recommend for 1080p uploads. */
const FINAL_MAX_KBPS = 12000;
/** Remotion's AAC default; the cut renderer uses less. */
const AUDIO_KBPS = 320;

function profileOf(input: RenderInput) {
  return input.compositionId === "TimelineV1" ? input.profile : undefined;
}

/** Composition clock with the pixel size of the encoded file. */
export function outputTiming(input: RenderInput) {
  const timing = compositionTiming(input);
  return { ...timing, ...renderDimensions(timing, profileOf(input)) };
}

/**
 * Fixed encoder settings per profile. A caller can only name a profile.
 * The final ceiling falls with duration so that a long export stays inside the output size limit
 * instead of being cut short by it; 90% leaves room for the rate-control buffer and the container.
 */
export function profileEncoder(input: RenderInput): CutEncoder {
  const profile = profileOf(input);
  if (profile === undefined) return { preset: "veryfast", crf: 23 };
  if (profile === "preview") return { preset: "superfast", crf: 28 };
  const { frameRate, durationInFrames } = compositionTiming(input);
  const seconds = (durationInFrames * frameRate.denominator) / frameRate.numerator;
  const budgetKbps = Math.floor((MAX_OUTPUT_BYTES * 8 * 0.9) / 1000 / seconds) - AUDIO_KBPS;
  return { preset: "fast", crf: 18, maxRateKbps: Math.min(FINAL_MAX_KBPS, budgetKbps) };
}
