import type { Timeline, TimelineSnapshot } from "./timeline.js";
import { canonical } from "./validation.js";

export interface EntityChanges {
  readonly added: number;
  readonly removed: number;
  /** Present in both, with other content or at another place. */
  readonly changed: number;
}
export interface TimelineDiff {
  readonly durationUs: { readonly before: string; readonly after: string };
  readonly frame: { readonly before: FrameSize; readonly after: FrameSize };
  readonly sources: EntityChanges;
  readonly tracks: EntityChanges;
  readonly clips: EntityChanges;
  readonly transitions: EntityChanges;
  /** Timed caption tracks. A caption clip counts as a clip. */
  readonly captions: EntityChanges;
  readonly audioMixChanged: boolean;
  readonly fontRolesChanged: boolean;
}
export interface FrameSize {
  readonly width: number;
  readonly height: number;
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
type Entity = { readonly id: string };
function changes(before: readonly Entity[], after: readonly Entity[]): EntityChanges {
  const old = new Map(before.map((item) => [item.id, item])),
    kept = after.filter((item) => old.has(item.id));
  return {
    added: after.length - kept.length,
    removed: before.length - kept.length,
    changed: kept.filter((item) => !same(item, old.get(item.id))).length,
  };
}
const frame = ({ composition }: TimelineSnapshot): FrameSize => ({
  width: composition.width,
  height: composition.height,
});

/** What differs between two states of a timeline, by entity ID. The states need not be adjacent. */
export function diffTimelines(from: Timeline, to: Timeline): TimelineDiff {
  const before = from.toSnapshot(),
    after = to.toSnapshot(),
    count = (of: (snapshot: TimelineSnapshot) => readonly Entity[]) =>
      changes(of(before), of(after));
  return {
    durationUs: {
      before: before.composition.durationUs,
      after: after.composition.durationUs,
    },
    frame: { before: frame(before), after: frame(after) },
    sources: count((s) => s.sources),
    // A track itself has only an ID and a kind. Its clips and transitions are counted below.
    tracks: count((s) => s.tracks.map(({ id, kind }) => ({ id, kind }))),
    clips: count((s) => s.tracks.flatMap((t) => t.clips)),
    transitions: count((s) => s.tracks.flatMap((t) => t.transitions)),
    captions: count((s) => s.captionsV1 ?? []),
    audioMixChanged: !same(before.audioMixV1, after.audioMixV1),
    fontRolesChanged: !same(before.fontRolesV1, after.fontRolesV1),
  };
}
