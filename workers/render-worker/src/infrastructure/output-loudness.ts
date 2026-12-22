import path from "node:path";
import { buildFfmpegArgs, FfmpegExecutor, parseLoudness } from "@editagent/media-core";
import type { ProgrammeLoudness, RenderInput, VerifiedAsset } from "../application/ports.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { mapTimeline } from "../application/timeline-mapping.js";

/** ebur128 prints one line per 100 ms; 30 minutes stay far below this. */
export const LOUDNESS_LOG_BYTES = 16777216;
/**
 * 0 LUFS cannot be reached by programme material: a full-scale 1 kHz tone on both channels
 * measures about 0. Only a runaway mix gets there. Platform targets are not checked here.
 */
const MAX_INTEGRATED_LUFS = 0;
/** At or below this true peak the output has no sound; AAC coding noise of silence is lower. */
const SILENT_DBTP = -70;
/** A source this loud must be heard in the output. The 20 dB gap keeps near-silence out of it. */
const AUDIBLE_DBTP = -50;

export function parseProgrammeLoudness(log: string, durationUs: bigint): ProgrammeLoudness {
  try {
    return parseLoudness(log, durationUs).loudness;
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
  if (loudness.integratedLufs > MAX_INTEGRATED_LUFS)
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
