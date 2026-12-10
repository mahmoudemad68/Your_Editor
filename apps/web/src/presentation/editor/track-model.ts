import type { EditorTimeline } from "../../editor-contract";
import { clipEnd, clipStart, type TimelineClipData } from "./time";

export type TrackKind = "video" | "audio" | "text" | "overlay" | "caption";
export interface TimelineItem {
  id: string;
  label: string;
  from: bigint;
  to: bigint;
  clip?: TimelineClipData;
  captionTrackId?: string;
}
export interface TrackLane {
  id: string;
  kind: TrackKind;
  items: TimelineItem[];
}

export const TRACK_NAMES: Record<TrackKind, string> = {
  video: "Video",
  audio: "Audio",
  text: "Text",
  overlay: "Overlay",
  caption: "Captions",
};

export function lanesFor(snapshot: EditorTimeline | null): TrackLane[] {
  const lanes: TrackLane[] =
    snapshot?.timeline.tracks.map((track) => {
      const kind = track.kind ?? "video";
      return {
        id: track.id,
        kind,
        items: track.clips.map((clip, index) => ({
          id: clip.id,
          label: clip.label ?? `Clip ${index + 1}`,
          from: clipStart(clip),
          to: clipEnd(clip),
          clip,
        })),
      };
    }) ?? [];
  if (snapshot) {
    for (const caption of snapshot.timeline.captionsV1 ?? []) {
      const items: TimelineItem[] = [];
      for (const lane of lanes) {
        if (lane.kind !== "video") continue;
        for (const { clip } of lane.items) {
          if (clip?.sourceId !== caption.assetId) continue;
          for (const [index, block] of caption.blocks.entries()) {
            const start = BigInt(block.startUs);
            const end = BigInt(block.endUs);
            const sourceIn = BigInt(clip.inPoint);
            const sourceOut = BigInt(clip.outPoint);
            if (start >= sourceOut || end <= sourceIn) continue;
            items.push({
              id: `${caption.id}-${clip.id}-${index}`,
              label: block.lines.flatMap((line) => line.map((word) => word.text)).join(" "),
              from: clipStart(clip) + (start > sourceIn ? start - sourceIn : 0n),
              to: clipStart(clip) + (end < sourceOut ? end : sourceOut) - sourceIn,
              captionTrackId: caption.id,
            });
          }
        }
      }
      if (items.length) lanes.push({ id: caption.id, kind: "caption", items });
    }
  }
  return Object.entries(TRACK_NAMES).flatMap(([key]) => {
    const kind = key as TrackKind;
    const matching = lanes.filter((lane) => lane.kind === kind);
    return matching.length ? matching : [{ id: kind, kind, items: [] }];
  });
}
