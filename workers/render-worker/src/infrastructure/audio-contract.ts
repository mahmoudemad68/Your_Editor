import path from "node:path";
import { FFprobeMediaProbe } from "@editagent/media-core";
import type { RenderInput, VerifiedAsset } from "../application/ports.js";
import { mapTimeline } from "../application/timeline-mapping.js";

/** Used clips only: source presence cannot come from public composition props. */
export function expectedTimelineAudio(
  input: RenderInput,
  audioSources: ReadonlySet<string>,
): boolean {
  if (input.compositionId === "FixtureV1") return false;
  return mapTimeline(input).clips.some(
    (m) => m.clip.sourceId !== null && audioSources.has(m.clip.sourceId),
  );
}
/** Executor independently inspects checksum-verified staged bytes. */
export async function stagedAudioSources(
  input: RenderInput,
  assets: readonly VerifiedAsset[],
  work: string,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  const sources = new Set<string>();
  if (input.compositionId === "FixtureV1") return sources;
  for (const asset of assets) {
    if (asset.kind === "image") continue;
    const p = await new FFprobeMediaProbe({ timeoutMs: 10000 }).inspect({
      filePath: path.join(work, asset.name),
      signal,
    });
    if (p.audioCodec !== null) sources.add(asset.sourceId);
  }
  return sources;
}
