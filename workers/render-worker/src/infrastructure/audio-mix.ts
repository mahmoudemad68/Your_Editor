import { createHash } from "node:crypto";
import path from "node:path";
import type { LoudnessTarget } from "@editagent/domain";
import { MusicDistanceError, writeSoundtrack } from "@editagent/media-core";
import type { VerifiedAsset } from "../application/ports.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { timelineAudio } from "../application/timeline-audio.js";
import type { TimelinePlan } from "../application/timeline-mapping.js";

/** Music that covers speech is a fault of the output, and the same input would repeat it. */
export const musicDistanceFailure = (error: unknown): unknown =>
  error instanceof MusicDistanceError
    ? new RenderOutputError("render_output_music_level_invalid", error.message, { cause: error })
    : error;
/**
 * Writes the whole soundtrack next to the staged assets and returns its file name, or null when no
 * used clip has sound. Its name has the staged-asset shape, so the bundle server can serve it.
 */
export async function renderAudioMix(
  plan: TimelinePlan,
  assets: readonly Pick<VerifiedAsset, "sourceId" | "name">[],
  audioSources: ReadonlySet<string>,
  work: string,
  signal: AbortSignal,
  loudness?: LoudnessTarget,
): Promise<string | null> {
  const mix = timelineAudio(plan, audioSources);
  if (mix.parts.length === 0) return null;
  const files = new Map(assets.map((a) => [a.sourceId, a.name]));
  const target = loudness ? { loudness } : {},
    name = `${createHash("sha256")
      .update("timeline-audio-mix\0")
      .update(JSON.stringify({ ...mix, ...target }))
      .digest("hex")}.wav`;
  await writeSoundtrack(
    {
      ...mix,
      ...target,
      output: path.join(work, name),
      parts: mix.parts.map(({ sourceId, ...part }) => {
        const file = files.get(sourceId);
        if (file === undefined) throw new Error("Missing verified source.");
        return { ...part, path: path.join(work, file) };
      }),
    },
    { signal, timeoutMs: 600000, processGroup: "supervised" },
  ).catch((error: unknown) => {
    throw musicDistanceFailure(error);
  });
  return name;
}
