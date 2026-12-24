import { DomainError } from "../../kernel/error.js";
import { RemoveRanges, type EditCommand, type RequestedRemoval } from "./commands.js";
import { planRangeRemoval, type RangeRemovalInput, type RequestedRange } from "./range-removal.js";
import type { Timeline } from "./timeline.js";

export interface RangeRemovalRequest extends Pick<RangeRemovalInput, "ranges" | "words"> {
  readonly commandId: string;
  readonly clipId: string;
  readonly paddingUs: bigint;
  readonly minimumClipUs: bigint;
  /** Maps a unique label to a stable UUIDv7, so the same request always yields the same command. */
  readonly identify: (label: string) => string;
}
const wire = (r: RequestedRange): RequestedRemoval => ({
  startUs: String(r.startUs),
  endUs: String(r.endUs),
  source: r.source,
});
/** Plans the cuts and names every fragment they create on any track. */
export function proposeRangeRemoval(timeline: Timeline, request: RangeRemovalRequest): EditCommand {
  const clips = timeline.tracks.flatMap((track) => track.clips),
    clip = clips.find((c) => c.id === request.clipId);
  if (!clip?.sourceId) throw new DomainError("Range removal needs a media clip.");
  const plan = planRangeRemoval({
    clip: {
      inPointUs: clip.inPoint,
      outPointUs: clip.outPoint,
      timelineStartUs: clip.timelineStartUs,
    },
    otherClips: timeline.tracks
      .filter((track) => ["video", "overlay", "audio"].includes(track.kind))
      .flatMap((track) => track.clips)
      .filter((c) => c.id !== clip.id)
      .map((c) => ({ startUs: c.timelineStartUs, endUs: c.timelineEndUs })),
    frameRate: timeline.composition.frameRate,
    ranges: request.ranges,
    words: request.words,
    paddingUs: request.paddingUs,
    minimumClipUs: request.minimumClipUs,
  });
  return RemoveRanges(request.commandId, timeline.id, {
    clipId: clip.id,
    removals: plan.removals.map(({ timeline: { startUs, endUs }, requested }, index) => {
      const stable = (label: string) => request.identify(`remove:${index}:${label}`);
      return {
        startUs: String(startUs),
        endUs: String(endUs),
        fragments: clips
          .filter((c) => c.timelineStartUs < startUs && c.timelineEndUs > endUs)
          .map((c) => ({
            clipId: c.id,
            rightClipId: stable(c.id),
            rightEffectIds: c.effects.map((e) => stable(e.id)),
          })),
        requested: requested.map(wire),
      };
    }),
    skipped: plan.skipped.map(wire),
  });
}
