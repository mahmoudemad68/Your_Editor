import type { EditorTimeline } from "../../editor-contract";
import { clipEnd, clipStart, type TimelineClipData } from "./time";

export type TrackKind = "video" | "audio" | "text" | "overlay" | "caption";

/** One item on a lane. Times are timeline microseconds (BigInt), never float seconds. */
export interface TimelineItem {
  id: string;
  label: string;
  from: bigint;
  to: bigint;
  /** Set for video clips: the saved clip the item stands for. */
  clip?: TimelineClipData;
  /** Set for caption blocks: the saved caption track and the block's text direction hint. */
  captionTrackId?: string;
  text?: string;
}

export interface TrackLane {
  id: string;
  kind: TrackKind;
  name: string;
  items: TimelineItem[];
}

export const TRACK_NAMES: Record<TrackKind, string> = {
  video: "Video",
  audio: "Audio",
  text: "Text",
  overlay: "Overlay",
  caption: "Captions",
};

/** Saved video clips in timeline order. The saved timeline only carries video tracks. */
export function videoClips(snapshot: EditorTimeline | null): TimelineClipData[] {
  return snapshot?.timeline.tracks.flatMap((track) => track.clips) ?? [];
}

/**
 * Caption blocks mapped onto the timeline. A block is stored in source time; it is shown where a
 * video clip retains that part of its source (in-point to out-point), offset to the clip's
 * timeline start. Blocks outside every retained range are not shown.
 */
export function captionItems(snapshot: EditorTimeline): TimelineItem[] {
  const items: TimelineItem[] = [];
  const clips = videoClips(snapshot);
  for (const caption of snapshot.timeline.captionsV1 ?? []) {
    for (const clip of clips) {
      if (clip.sourceId !== caption.assetId) continue;
      const sourceIn = BigInt(clip.inPoint);
      const sourceOut = BigInt(clip.outPoint);
      for (const [index, block] of caption.blocks.entries()) {
        const start = BigInt(block.startUs);
        const end = BigInt(block.endUs);
        if (start >= sourceOut || end <= sourceIn) continue;
        const text = block.lines.map((line) => line.map((word) => word.text).join(" ")).join("\n");
        items.push({
          id: `${caption.id}:${clip.id}:${index}`,
          label: text,
          text,
          from: clipStart(clip) + (start > sourceIn ? start - sourceIn : 0n),
          to: clipStart(clip) + (end < sourceOut ? end : sourceOut) - sourceIn,
          captionTrackId: caption.id,
        });
      }
    }
  }
  return items.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/**
 * Lanes for the timeline view: one per saved video track, then audio, text and overlay lanes
 * (the saved timeline has no items for them yet) and a caption lane.
 */
export function lanesFor(snapshot: EditorTimeline | null): TrackLane[] {
  const tracks = snapshot?.timeline.tracks ?? [];
  const video: TrackLane[] = tracks.map((track, trackIndex) => ({
    id: track.id,
    kind: "video",
    name: tracks.length > 1 ? `Video ${trackIndex + 1}` : TRACK_NAMES.video,
    items: track.clips.map((clip) => ({
      id: clip.id,
      label: clipLabel(snapshot, clip.id),
      from: clipStart(clip),
      to: clipEnd(clip),
      clip,
    })),
  }));
  if (video.length === 0) video.push({ id: "video", kind: "video", name: "Video", items: [] });
  const empty = (kind: TrackKind): TrackLane => ({
    id: kind,
    kind,
    name: TRACK_NAMES[kind],
    items: [],
  });
  return [
    ...video,
    empty("audio"),
    empty("text"),
    empty("overlay"),
    {
      id: "captions",
      kind: "caption",
      name: TRACK_NAMES.caption,
      items: snapshot ? captionItems(snapshot) : [],
    },
  ];
}

/** "Clip N" by position in timeline order, matching the existing editor's labels. */
export function clipLabel(
  snapshot: EditorTimeline | null,
  clipId: string,
  translate: (label: string) => string = (label) => label,
): string {
  const index = videoClips(snapshot).findIndex((clip) => clip.id === clipId);
  return `${translate("Clip")} ${index + 1}`;
}

/** Clip ids whose saved placement or source range differs between two snapshots. */
export function changedClipIds(
  before: EditorTimeline | null,
  after: EditorTimeline | null,
): Set<string> {
  const changed = new Set<string>();
  if (!before || !after) return changed;
  const previous = new Map(videoClips(before).map((clip) => [clip.id, clip]));
  for (const clip of videoClips(after)) {
    const old = previous.get(clip.id);
    if (
      !old ||
      old.inPoint !== clip.inPoint ||
      old.outPoint !== clip.outPoint ||
      old.timelineStartUs !== clip.timelineStartUs ||
      old.sourceId !== clip.sourceId
    )
      changed.add(clip.id);
  }
  return changed;
}
