/**
 * US-315: the closed set of render profiles. A profile names an intent; encoder settings belong
 * to the render worker and are never accepted from a caller.
 */
export const RENDER_PROFILES = ["preview", "final"] as const;
export type RenderProfile = (typeof RENDER_PROFILES)[number];

export function isRenderProfile(value: unknown): value is RenderProfile {
  return RENDER_PROFILES.some((profile) => profile === value);
}

/** Orientation-independent box: 540p preview, and the SRS 6.2 limit of 1080p for a final. */
const BOUNDS: Readonly<Record<RenderProfile, { shortSide: number; longSide: number }>> = {
  preview: { shortSide: 540, longSide: 960 },
  final: { shortSide: 1080, longSide: 1920 },
};

export interface RenderDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Output size of a composition: scaled down to the profile's box, never up, with each side
 * rounded to the nearest even size as yuv420p needs. Without a profile (jobs admitted before
 * US-315) the output keeps the composition size.
 */
export function renderDimensions(
  composition: RenderDimensions,
  profile?: RenderProfile,
): RenderDimensions {
  const { width, height } = composition;
  for (const side of [width, height])
    if (!Number.isSafeInteger(side) || side < 2 || side % 2)
      throw new Error("Composition dimensions must be positive even integers.");
  if (profile === undefined) return { width, height };
  const bound = BOUNDS[profile];
  const scale = Math.min(
    1,
    bound.shortSide / Math.min(width, height),
    bound.longSide / Math.max(width, height),
  );
  const fit = (side: number) => Math.round((side * scale) / 2) * 2;
  const output = { width: fit(width), height: fit(height) };
  if (output.width < 2 || output.height < 2)
    throw new Error("Composition is too narrow for this render profile.");
  return output;
}

/** Why a render was refused, before or after it ran. These codes are the durable job failure
 * reason. */
export const RENDER_OUTPUT_FAILURES = [
  "render_output_size_invalid",
  "render_output_container_invalid",
  "render_output_resolution_invalid",
  "render_output_frame_rate_invalid",
  "render_output_duration_invalid",
  "render_output_streams_invalid",
  "render_output_loudness_invalid",
  "render_text_glyphs_missing",
] as const;
export type RenderOutputFailure = (typeof RENDER_OUTPUT_FAILURES)[number];

export function isRenderOutputFailure(value: unknown): value is RenderOutputFailure {
  return RENDER_OUTPUT_FAILURES.some((failure) => failure === value);
}
