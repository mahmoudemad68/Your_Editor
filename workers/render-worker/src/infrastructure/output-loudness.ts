import path from "node:path";
import type { LoudnessTarget } from "@editagent/domain";
import {
  buildFfmpegArgs,
  FfmpegExecutor,
  parseLoudnessSummary,
  QUIET_PROGRAMME_LUFS,
} from "@editagent/media-core";
import type { ProgrammeLoudness, RenderInput, VerifiedAsset } from "../application/ports.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { mapTimeline } from "../application/timeline-mapping.js";

/** ebur128 prints one line per 100 ms; 30 minutes stay far below this. */
export const LOUDNESS_LOG_BYTES = 16777216;
/**
 * The loudest signal that fits in full scale, a clipped 3 kHz square wave on both channels, measures
 * about 6 LUFS. Loud but valid material stays below that; twice full scale is a broken mix.
 */
const MAX_INTEGRATED_LUFS = 12;
/** BS.1770 integrated loudness needs one whole 400 ms block. FFmpeg prints -70 LUFS without one. */
const GATING_BLOCK_SAMPLES = 19200n;
/** At or below this true peak the output has no sound; AAC coding noise of silence is lower. */
const SILENT_DBTP = -70;
/** A source this loud must be heard in the output. The 20 dB gap keeps near-silence out of it. */
const AUDIBLE_DBTP = -50;

/** True peak is measured from the first sample, so even one frame of sound has one. */
export function parseProgrammeLoudness(log: string, decodedSamples: bigint): ProgrammeLoudness {
  try {
    const summary = parseLoudnessSummary(log);
    return decodedSamples < GATING_BLOCK_SAMPLES ? { ...summary, integratedLufs: null } : summary;
  } catch (cause) {
    throw new RenderOutputError(
      "render_output_loudness_invalid",
      "Rendered loudness could not be measured.",
      { cause },
    );
  }
}

/** `sourcesAudible` decodes sources, so it is asked only about a silent output. */
export async function assertLoudness(
  loudness: ProgrammeLoudness,
  sourcesAudible: () => Promise<boolean>,
): Promise<void> {
  if (loudness.integratedLufs !== null && loudness.integratedLufs > MAX_INTEGRATED_LUFS)
    throw new RenderOutputError(
      "render_output_loudness_invalid",
      `Rendered loudness ${loudness.integratedLufs} LUFS is not a plausible programme.`,
    );
  if (loudness.truePeakDbtp <= SILENT_DBTP && (await sourcesAudible()))
    throw new RenderOutputError(
      "render_output_loudness_invalid",
      "Rendered audio is silent although its sources are audible.",
    );
}

/**
 * The encoded file has to meet the requested platform loudness. Sound that is too short to have
 * an integrated loudness, or too quiet to be normalized, has none to check. Its peak is checked.
 */
export function assertLoudnessTarget(loudness: ProgrammeLoudness, target: LoudnessTarget): void {
  const { integratedLufs, truePeakDbtp } = loudness;
  // Measurements have one decimal place; the second term only absorbs binary rounding.
  const missed =
    integratedLufs !== null &&
    integratedLufs > QUIET_PROGRAMME_LUFS + 1 &&
    Math.abs(integratedLufs - target.integratedLufs) > target.toleranceLu + 1e-9;
  if (missed || truePeakDbtp > target.maxTruePeakDbtp)
    throw new RenderOutputError(
      "render_output_loudness_invalid",
      `Rendered loudness ${integratedLufs} LUFS and ${truePeakDbtp} dBTP miss the target.`,
    );
}

/** The loudness rules came with profiles: a payload without one keeps its earlier validation. */
export function hasLoudnessRules(input: RenderInput): boolean {
  return (
    input.compositionId === "TimelineV1" &&
    (input.profile !== undefined || input.loudness !== undefined)
  );
}

/** True when any used source range is clearly audible after the clip's own gain. */
export async function timelineSourcesAudible(
  input: RenderInput,
  assets: readonly Pick<VerifiedAsset, "sourceId" | "name">[],
  audioSources: ReadonlySet<string>,
  work: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (input.compositionId !== "TimelineV1") return false;
  for (const { clip, volume } of mapTimeline(input).clips) {
    if (clip.sourceId === null || !audioSources.has(clip.sourceId)) continue;
    const asset = assets.find((a) => a.sourceId === clip.sourceId);
    if (!asset) throw new Error("Missing verified source.");
    const startUs = BigInt(clip.inPoint),
      durationUs = BigInt(clip.outPoint) - startUs;
    const result = await new FfmpegExecutor(1).execute(
      buildFfmpegArgs({
        input: { path: path.join(work, asset.name), startUs, durationUs },
        output: { format: "null", maps: ["0:a:0"], audioFilters: [{ kind: "ebur128" }] },
      }),
      { timeoutMs: 300000, signal, maxCaptureBytes: LOUDNESS_LOG_BYTES },
    );
    // A range past the end of the source's audio decodes to nothing and has no summary peak.
    const peak = /Peak:\s*(-?[0-9]+(?:\.[0-9]+)?)\s+dBFS/.exec(
      result.stderr.slice(result.stderr.lastIndexOf("Summary:")),
    )?.[1];
    if (peak !== undefined && Number(peak) + 20 * Math.log10(volume) > AUDIBLE_DBTP) return true;
  }
  return false;
}
