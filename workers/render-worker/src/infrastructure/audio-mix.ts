import { createHash } from "node:crypto";
import path from "node:path";
import { writeAudioMix } from "@editagent/media-core";
import type { VerifiedAsset } from "../application/ports.js";
import { timelineAudio } from "../application/timeline-audio.js";
import type { TimelinePlan } from "../application/timeline-mapping.js";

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
): Promise<string | null> {
  const mix = timelineAudio(plan, audioSources);
  if (mix.parts.length === 0) return null;
  const files = new Map(assets.map((a) => [a.sourceId, a.name]));
  const name = `${createHash("sha256").update("timeline-audio-mix\0").update(JSON.stringify(mix)).digest("hex")}.wav`;
  await writeAudioMix(
    {
      samples: mix.samples,
      output: path.join(work, name),
      parts: mix.parts.map(({ sourceId, ...part }) => {
        const file = files.get(sourceId);
        if (file === undefined) throw new Error("Missing verified source.");
        return { ...part, path: path.join(work, file) };
      }),
    },
    { signal, timeoutMs: 600000, processGroup: "supervised" },
  );
  return name;
}
