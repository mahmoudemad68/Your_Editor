import { DomainError } from "../../kernel/error.js";
import { uuidV7 } from "../../kernel/id.js";
import { microseconds } from "../../kernel/time.js";
import {
  Caption,
  Clip,
  ComponentInstance,
  Timeline,
  Transition,
  newestVersion,
  requireVersion,
  timelineVersion,
  type ClipSnapshot,
  type SourceSnapshot,
  type TimelineDocumentVersion,
  type TimelineSnapshot,
  type TransitionSnapshot,
} from "./timeline.js";
import { object, list, text, numeric, unique, canonical } from "./validation.js";
import {
  restoreCaptionTrack,
  captionStyle,
  restyleCaptionTrack,
  type CaptionTrackV1,
  type CaptionStyleV1,
} from "./captions.js";
import {
  REFRAME_ASPECTS,
  reframeAspect,
  restoreReframe,
  sliceReframe,
  type ReframeAspect,
  type ReframeV1,
} from "./reframe.js";
import { fontRole, restoreFontRoles, roleFontId, type FontRole } from "./font-roles.js";
import { restoreZoom, zoomOverlaps, type ZoomV1 } from "./zoom.js";
import { restoreComponentInstance, type ComponentInstanceV1 } from "./component-instance.js";
import { maximumTransitionUs } from "./transition.js";
import {
  MAX_RANGE_REMOVALS,
  RANGE_REMOVAL_SOURCES,
  type RangeRemovalSource,
} from "./range-removal.js";
import { AUDIO_MIX_LIMITS, restoreAudioMix, type AudioMixV1, type MusicClip } from "./audio-mix.js";
import { BROLL_LIMITS, restoreBroll, type BrollV1 } from "./broll.js";

type CommandVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
interface Base {
  readonly schemaVersion: CommandVersion;
  readonly id: string;
  readonly timelineId: string;
}
export interface FragmentIds {
  clipId: string;
  rightClipId: string;
  rightEffectIds: string[];
}
export interface ClipReframe {
  clipId: string;
  effectId: string;
  reframe: ReframeV1;
}
/** One piece of B-roll. A crop path fills the frame, and a zoom moves a still picture. */
export interface BrollClip {
  clipId: string;
  sourceId: string;
  inPoint: string;
  outPoint: string;
  timelineStartUs: string;
  reframe: { effectId: string; reframe: ReframeV1 } | null;
  zoom: { effectId: string; zoom: ZoomV1 } | null;
}
/** A range as its requester stated it, in source-media microseconds. */
export interface RequestedRemoval {
  startUs: string;
  endUs: string;
  source: RangeRemovalSource;
}
/** One cut in composition microseconds, before any cut of the same command has rippled. */
export interface RangeRemoval {
  startUs: string;
  endUs: string;
  fragments: FragmentIds[];
  /** The requests that produced this cut. */
  requested: RequestedRemoval[];
}
export type PluginTransition = Extract<TransitionSnapshot, { kind: "component" }>;
export type EditCommand = Base &
  (
    | {
        /** Puts a transition plugin on the join of two clips. Replaces what the join had. */
        readonly type: "AddTransition";
        readonly payload: { transition: PluginTransition };
      }
    | {
        /** Adds the B-roll with its sources on an overlay track of its own. Replaces earlier B-roll. */
        readonly type: "AddBroll";
        readonly payload: { broll: BrollV1; sources: SourceSnapshot[]; clips: BrollClip[] };
      }
    | {
        /** Adds the music source, its own audio track and the mix. Replaces an earlier bed. */
        readonly type: "AddMusic";
        readonly payload: { source: SourceSnapshot; clips: MusicClip[]; mix: AudioMixV1 };
      }
    | {
        /** Replaces levels, fades and ducking. The music track stays the same. */
        readonly type: "SetAudioMix";
        readonly payload: { mix: AudioMixV1 };
      }
    | {
        /** Adds one zoom to a picture clip. The clip keeps its other zooms and its crop path. */
        readonly type: "AddZoom";
        readonly payload: { clipId: string; effectId: string; zoom: ZoomV1 };
      }
    | {
        /** Shows a component on a graphics track, which it creates on top when it does not exist. */
        readonly type: "AddComponent";
        readonly payload: {
          component: ComponentInstanceV1;
          clipId: string;
          trackId: string;
          startUs: string;
          endUs: string;
        };
      }
    | {
        /** Selects the output ratio and replaces the crop path of every picture clip. */
        readonly type: "ReframeTimeline";
        readonly payload: { aspect: ReframeAspect; clips: ClipReframe[] };
      }
    | {
        /** Chooses the font of one kind of text by its registry ID. */
        readonly type: "SetFontRole";
        readonly payload: { role: FontRole; fontId: string };
      }
    | { readonly type: "AddTimedCaption"; readonly payload: { caption: CaptionTrackV1 } }
    | {
        readonly type: "UpdateCaptionStyle";
        readonly payload: { captionId: string; style: CaptionStyleV1 };
      }
    | {
        readonly type: "TrimClip";
        readonly payload: { clipId: string; startUs: string; endUs: string };
      }
    | {
        readonly type: "SplitClip";
        readonly payload: {
          clipId: string;
          atUs: string;
          rightClipId: string;
          rightEffectIds: string[];
        };
      }
    | {
        readonly type: "MoveClip";
        readonly payload: { clipId: string; trackId: string; startUs: string };
      }
    | {
        readonly type: "DeleteRange";
        readonly payload: { startUs: string; endUs: string; fragments: FragmentIds[] };
      }
    | {
        readonly type: "RemoveRanges";
        readonly payload: {
          clipId: string;
          removals: RangeRemoval[];
          /** Requests that no cut covers. */
          skipped: RequestedRemoval[];
        };
      }
    | { readonly type: "InsertClip"; readonly payload: { clip: ClipSnapshot } }
    | {
        readonly type: "SetProperty";
        readonly payload: {
          clipId: string;
          key: "opacity" | "volumeDb" | "text";
          value: number | string;
        };
      }
    | {
        readonly type: "AddCaption";
        readonly payload: {
          captionId: string;
          trackId: string;
          startUs: string;
          endUs: string;
          text: string;
        };
      }
  );
export interface InverseCommand {
  schemaVersion: TimelineDocumentVersion;
  type: "RestoreTimeline";
  expected: TimelineSnapshot;
  restore: TimelineSnapshot;
}
export interface AppliedEdit {
  readonly timeline: Timeline;
  readonly inverse: InverseCommand;
  readonly command: EditCommand;
}
export interface CommandLog {
  schemaVersion: TimelineDocumentVersion;
  timelineId: string;
  commands: EditCommand[];
}
export interface HistoryEntry {
  command: EditCommand;
  inverse: InverseCommand;
}
export interface CommandHistory {
  schemaVersion: TimelineDocumentVersion;
  snapshot: TimelineSnapshot;
  entries: HistoryEntry[];
  cursor: number;
  maxEntries: number;
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export function serializeCommand(value: EditCommand): string {
  return JSON.stringify(canonical(parseCommand(value)));
}
const id = (value: unknown) => uuidV7(text(value));
const time = (value: unknown) => String(microseconds(text(value)));
function range(start: string, end: string): void {
  if (BigInt(end) <= BigInt(start)) throw new DomainError("Command range must be positive.");
}
const ids = (value: unknown) => list(value).map(id);
const fragmentIds = (value: unknown): FragmentIds[] => {
  const fragments = list(value).map((item) => {
    const f = object(item, ["clipId", "rightClipId", "rightEffectIds"]);
    return {
      clipId: id(f.clipId),
      rightClipId: id(f.rightClipId),
      rightEffectIds: ids(f.rightEffectIds),
    };
  });
  unique(fragments.map((f) => f.clipId));
  return fragments;
};
const requestedRemovals = (value: unknown): RequestedRemoval[] => {
  const requested = list(value).map((item) => {
    const r = object(item, ["startUs", "endUs", "source"]),
      startUs = time(r.startUs),
      endUs = time(r.endUs),
      source = r.source as RangeRemovalSource;
    range(startUs, endUs);
    if (!RANGE_REMOVAL_SOURCES.includes(source))
      throw new DomainError("Unknown range removal source.");
    return { startUs, endUs, source };
  });
  if (requested.length > MAX_RANGE_REMOVALS)
    throw new DomainError("Range removal provenance exceeds its explicit bound.");
  return requested;
};
function brollPayload(value: unknown): Payload<"AddBroll"> {
  const p = object(value, ["broll", "sources", "clips"]),
    broll = restoreBroll(p.broll),
    sources = list(p.sources).map((item): SourceSnapshot => {
      const s = object(item, ["id", "kind", "durationUs"]);
      if (s.kind !== "video" && s.kind !== "image")
        throw new DomainError("B-roll needs a source with a picture.");
      return { id: id(s.id), kind: s.kind, durationUs: time(s.durationUs) };
    }),
    clips = list(p.clips).map((item): BrollClip => {
      const c = object(item, [
          "clipId",
          "sourceId",
          "inPoint",
          "outPoint",
          "timelineStartUs",
          "reframe",
          "zoom",
        ]),
        inPoint = time(c.inPoint),
        outPoint = time(c.outPoint),
        timelineStartUs = time(c.timelineStartUs),
        length = BigInt(outPoint) - BigInt(inPoint),
        effect = (raw: unknown, key: "reframe" | "zoom") =>
          raw === null ? null : object(raw, ["effectId", key]),
        path = effect(c.reframe, "reframe"),
        move = effect(c.zoom, "zoom");
      if (length < BROLL_LIMITS.minClipUs || length > BROLL_LIMITS.maxClipUs)
        throw new DomainError("A B-roll clip is two to four seconds long.");
      if (BigInt(timelineStartUs) < BigInt(broll.hookEndUs))
        throw new DomainError("B-roll cannot cover the hook.");
      return {
        clipId: id(c.clipId),
        sourceId: id(c.sourceId),
        inPoint,
        outPoint,
        timelineStartUs,
        reframe: path && { effectId: id(path.effectId), reframe: restoreReframe(path.reframe) },
        zoom: move && { effectId: id(move.effectId), zoom: restoreZoom(move.zoom) },
      };
    });
  if (clips.length < 1 || clips.length > BROLL_LIMITS.maxClips)
    throw new DomainError("Adding B-roll needs a bounded, nonempty clip list.");
  unique(sources.map((s) => s.id));
  const used = new Set(clips.map((c) => c.sourceId));
  if (used.size !== sources.length || sources.some((s) => !used.has(s.id)))
    throw new DomainError("B-roll names exactly the sources that it shows.");
  // A picture that stands still for seconds looks like a frozen video.
  if (clips.some((c) => !c.zoom && sources.find((s) => s.id === c.sourceId)!.kind === "image"))
    throw new DomainError("A still picture needs a move.");
  return { broll, sources, clips };
}
function commandVersion(type: unknown): CommandVersion {
  if (type === "AddTransition") return 10;
  if (type === "AddBroll") return 9;
  if (type === "AddComponent") return 8;
  if (type === "AddZoom") return 7;
  if (type === "SetFontRole") return 6;
  if (type === "AddMusic" || type === "SetAudioMix") return 5;
  if (type === "ReframeTimeline") return 4;
  if (type === "RemoveRanges") return 3;
  return type === "AddTimedCaption" || type === "UpdateCaptionStyle" ? 2 : 1;
}
/** The oldest log and history version that admits each command version. */
const commandDocuments: Readonly<Record<CommandVersion, TimelineDocumentVersion>> = {
  1: 1,
  2: "1.1.0",
  3: "1.2.0",
  4: "1.3.0",
  5: "1.4.0",
  6: "1.5.0",
  7: "1.6.0",
  8: "1.7.0",
  9: "1.8.0",
  10: "1.9.0",
};
const commandDocument = (command: EditCommand) => commandDocuments[command.schemaVersion];
export function parseCommand(value: unknown): EditCommand {
  const d = object(typeof value === "string" ? JSON.parse(value) : value, [
    "schemaVersion",
    "id",
    "timelineId",
    "type",
    "payload",
  ]);
  const schemaVersion = commandVersion(d.type);
  if (d.schemaVersion !== schemaVersion)
    throw new DomainError("Unsupported command schema version.");
  const base = {
    schemaVersion,
    id: id(d.id),
    timelineId: id(d.timelineId),
  };
  let command: EditCommand;
  switch (d.type) {
    case "AddTransition": {
      const p = object(d.payload, ["transition"]),
        transition = Transition.restore(p.transition).toSnapshot();
      if (transition.kind !== "component")
        throw new DomainError("Adding a transition needs its component.");
      command = { ...base, type: d.type, payload: { transition } };
      break;
    }
    case "AddBroll": {
      command = { ...base, type: d.type, payload: brollPayload(d.payload) };
      break;
    }
    case "AddMusic": {
      const p = object(d.payload, ["source", "clips", "mix"]),
        source = object(p.source, ["id", "kind", "durationUs"]),
        mix = restoreAudioMix(p.mix),
        clips = list(p.clips).map((item) => {
          const c = object(item, ["clipId", "inPoint", "outPoint", "timelineStartUs"]),
            inPoint = time(c.inPoint),
            outPoint = time(c.outPoint);
          range(inPoint, outPoint);
          return {
            clipId: id(c.clipId),
            inPoint,
            outPoint,
            timelineStartUs: time(c.timelineStartUs),
          };
        });
      if (source.kind !== "video" && source.kind !== "audio")
        throw new DomainError("Music needs a source with sound.");
      if (!mix.music || clips.length < 1 || clips.length > AUDIO_MIX_LIMITS.maxMusicClips)
        throw new DomainError("Adding music needs its settings and a bounded clip list.");
      command = {
        ...base,
        type: d.type,
        payload: {
          source: { id: id(source.id), kind: source.kind, durationUs: time(source.durationUs) },
          clips,
          mix,
        },
      };
      break;
    }
    case "SetAudioMix": {
      const p = object(d.payload, ["mix"]);
      command = { ...base, type: d.type, payload: { mix: restoreAudioMix(p.mix) } };
      break;
    }
    case "AddZoom": {
      const p = object(d.payload, ["clipId", "effectId", "zoom"]);
      command = {
        ...base,
        type: d.type,
        payload: { clipId: id(p.clipId), effectId: id(p.effectId), zoom: restoreZoom(p.zoom) },
      };
      break;
    }
    case "AddComponent": {
      const p = object(d.payload, ["component", "clipId", "trackId", "startUs", "endUs"]),
        startUs = time(p.startUs),
        endUs = time(p.endUs);
      range(startUs, endUs);
      command = {
        ...base,
        type: d.type,
        payload: {
          component: restoreComponentInstance(p.component),
          clipId: id(p.clipId),
          trackId: id(p.trackId),
          startUs,
          endUs,
        },
      };
      break;
    }
    case "ReframeTimeline": {
      const p = object(d.payload, ["aspect", "clips"]),
        aspect = reframeAspect(p.aspect);
      const clips = list(p.clips).map((item) => {
        const c = object(item, ["clipId", "effectId", "reframe"]);
        return {
          clipId: id(c.clipId),
          effectId: id(c.effectId),
          reframe: restoreReframe(c.reframe),
        };
      });
      unique(clips.map((c) => c.clipId));
      if (clips.length === 0 || clips.some((c) => c.reframe.aspect !== aspect))
        throw new DomainError("Reframing needs clips, and paths of its own aspect.");
      command = { ...base, type: d.type, payload: { aspect, clips } };
      break;
    }
    case "SetFontRole": {
      const p = object(d.payload, ["role", "fontId"]);
      command = {
        ...base,
        type: d.type,
        payload: { role: fontRole(p.role), fontId: roleFontId(p.fontId) },
      };
      break;
    }
    case "AddTimedCaption": {
      const p = object(d.payload, ["caption"]);
      command = { ...base, type: d.type, payload: { caption: restoreCaptionTrack(p.caption) } };
      break;
    }
    case "UpdateCaptionStyle": {
      const p = object(d.payload, ["captionId", "style"]);
      command = {
        ...base,
        type: d.type,
        payload: { captionId: id(p.captionId), style: captionStyle(p.style) },
      };
      break;
    }
    case "TrimClip": {
      const p = object(d.payload, ["clipId", "startUs", "endUs"]);
      const startUs = time(p.startUs),
        endUs = time(p.endUs);
      range(startUs, endUs);
      command = { ...base, type: d.type, payload: { clipId: id(p.clipId), startUs, endUs } };
      break;
    }
    case "SplitClip": {
      const p = object(d.payload, ["clipId", "atUs", "rightClipId", "rightEffectIds"]);
      command = {
        ...base,
        type: d.type,
        payload: {
          clipId: id(p.clipId),
          atUs: time(p.atUs),
          rightClipId: id(p.rightClipId),
          rightEffectIds: ids(p.rightEffectIds),
        },
      };
      break;
    }
    case "MoveClip": {
      const p = object(d.payload, ["clipId", "trackId", "startUs"]);
      command = {
        ...base,
        type: d.type,
        payload: { clipId: id(p.clipId), trackId: id(p.trackId), startUs: time(p.startUs) },
      };
      break;
    }
    case "DeleteRange": {
      const p = object(d.payload, ["startUs", "endUs", "fragments"]);
      const startUs = time(p.startUs),
        endUs = time(p.endUs);
      range(startUs, endUs);
      const fragments = fragmentIds(p.fragments);
      command = { ...base, type: d.type, payload: { startUs, endUs, fragments } };
      break;
    }
    case "RemoveRanges": {
      const p = object(d.payload, ["clipId", "removals", "skipped"]);
      const removals = list(p.removals).map((item) => {
        const r = object(item, ["startUs", "endUs", "fragments", "requested"]),
          startUs = time(r.startUs),
          endUs = time(r.endUs),
          requested = requestedRemovals(r.requested);
        range(startUs, endUs);
        if (!requested.length) throw new DomainError("Every removal needs its requested ranges.");
        return { startUs, endUs, fragments: fragmentIds(r.fragments), requested };
      });
      if (removals.length < 1 || removals.length > MAX_RANGE_REMOVALS)
        throw new DomainError("Range removal needs a bounded, nonempty removal list.");
      if (removals.some((r, i) => i > 0 && BigInt(r.startUs) <= BigInt(removals[i - 1]!.endUs)))
        throw new DomainError("Removals must be ascending, disjoint and not adjacent.");
      command = {
        ...base,
        type: d.type,
        payload: { clipId: id(p.clipId), removals, skipped: requestedRemovals(p.skipped) },
      };
      break;
    }
    case "InsertClip": {
      const p = object(d.payload, ["clip"]);
      const clip = Clip.restore(p.clip).toSnapshot();
      if (clip.effects.some((e) => e.kind === "reframe"))
        throw new DomainError("Reframe paths enter a timeline only through ReframeTimeline.");
      if (clip.effects.some((e) => e.kind === "zoom"))
        throw new DomainError("Zooms enter a timeline only through AddZoom.");
      command = { ...base, type: d.type, payload: { clip } };
      break;
    }
    case "SetProperty": {
      const p = object(d.payload, ["clipId", "key", "value"]);
      if (!["opacity", "volumeDb", "text"].includes(p.key as string))
        throw new DomainError("Unsupported property key.");
      const key = p.key as "opacity" | "volumeDb" | "text",
        value =
          key === "text"
            ? text(p.value)
            : numeric(p.value, key === "opacity" ? 0 : -60, key === "opacity" ? 1 : 12);
      command = { ...base, type: d.type, payload: { clipId: id(p.clipId), key, value } };
      break;
    }
    case "AddCaption": {
      const p = object(d.payload, ["captionId", "trackId", "startUs", "endUs", "text"]);
      const startUs = time(p.startUs),
        endUs = time(p.endUs);
      range(startUs, endUs);
      command = {
        ...base,
        type: d.type,
        payload: {
          captionId: id(p.captionId),
          trackId: id(p.trackId),
          startUs,
          endUs,
          text: text(p.text),
        },
      };
      break;
    }
    default:
      throw new DomainError("Unknown edit command type.");
  }
  return freeze(command);
}
type Payload<K extends EditCommand["type"]> = Extract<EditCommand, { type: K }>["payload"];
function make<K extends EditCommand["type"]>(
  type: K,
  commandId: string,
  timelineId: string,
  payload: Payload<K>,
): EditCommand {
  return parseCommand({
    schemaVersion: commandVersion(type),
    id: commandId,
    timelineId,
    type,
    payload,
  });
}
export const TrimClip = (id: string, timeline: string, payload: Payload<"TrimClip">) =>
  make("TrimClip", id, timeline, payload);
export const SplitClip = (id: string, timeline: string, payload: Payload<"SplitClip">) =>
  make("SplitClip", id, timeline, payload);
export const MoveClip = (id: string, timeline: string, payload: Payload<"MoveClip">) =>
  make("MoveClip", id, timeline, payload);
export const DeleteRange = (id: string, timeline: string, payload: Payload<"DeleteRange">) =>
  make("DeleteRange", id, timeline, payload);
export const RemoveRanges = (id: string, timeline: string, payload: Payload<"RemoveRanges">) =>
  make("RemoveRanges", id, timeline, payload);
export const InsertClip = (id: string, timeline: string, payload: Payload<"InsertClip">) =>
  make("InsertClip", id, timeline, payload);
export const SetProperty = (id: string, timeline: string, payload: Payload<"SetProperty">) =>
  make("SetProperty", id, timeline, payload);
export const AddCaption = (id: string, timeline: string, payload: Payload<"AddCaption">) =>
  make("AddCaption", id, timeline, payload);
export const AddTimedCaption = (
  id: string,
  timeline: string,
  payload: Payload<"AddTimedCaption">,
) => make("AddTimedCaption", id, timeline, payload);
export const UpdateCaptionStyle = (
  id: string,
  timeline: string,
  payload: Payload<"UpdateCaptionStyle">,
) => make("UpdateCaptionStyle", id, timeline, payload);
export const ReframeTimeline = (
  id: string,
  timeline: string,
  payload: Payload<"ReframeTimeline">,
) => make("ReframeTimeline", id, timeline, payload);
export const AddMusic = (id: string, timeline: string, payload: Payload<"AddMusic">) =>
  make("AddMusic", id, timeline, payload);
export const SetAudioMix = (id: string, timeline: string, payload: Payload<"SetAudioMix">) =>
  make("SetAudioMix", id, timeline, payload);
export const SetFontRole = (id: string, timeline: string, payload: Payload<"SetFontRole">) =>
  make("SetFontRole", id, timeline, payload);
export const AddBroll = (id: string, timeline: string, payload: Payload<"AddBroll">) =>
  make("AddBroll", id, timeline, payload);
export const AddZoom = (id: string, timeline: string, payload: Payload<"AddZoom">) =>
  make("AddZoom", id, timeline, payload);
export const AddComponent = (id: string, timeline: string, payload: Payload<"AddComponent">) =>
  make("AddComponent", id, timeline, payload);
export const AddTransition = (id: string, timeline: string, payload: Payload<"AddTransition">) =>
  make("AddTransition", id, timeline, payload);

function locate(snapshot: TimelineSnapshot, clipId: string) {
  for (const track of snapshot.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, index, clip: track.clips[index]! };
  }
  throw new DomainError("Command refers to a missing clip.");
}
function end(clip: ClipSnapshot): bigint {
  return BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint);
}
function crop(
  clip: ClipSnapshot,
  start: bigint,
  stop: bigint,
  newId = clip.id,
  effectIds = clip.effects.map((e) => e.id),
): ClipSnapshot {
  const oldStart = BigInt(clip.timelineStartUs),
    intrinsic = clip.kind === "caption" || clip.kind === "graphics";
  if (start < oldStart || stop > end(clip) || start >= stop)
    throw new DomainError("Trim/split range exceeds clip.");
  if (effectIds.length !== clip.effects.length)
    throw new DomainError("Every copied effect needs an explicit ID.");
  const inPoint = intrinsic ? 0n : BigInt(clip.inPoint) + start - oldStart,
    outPoint = inPoint + stop - start;
  return {
    ...clip,
    id: newId,
    timelineStartUs: String(start),
    inPoint: String(inPoint),
    outPoint: String(outPoint),
    effects: clip.effects.map((effect, i) => {
      const identity = { id: effectIds[i]!, clipId: newId };
      return effect.kind === "reframe"
        ? { ...effect, ...identity, value: sliceReframe(effect.value, inPoint, outPoint) }
        : { ...effect, ...identity };
    }),
  };
}
const musicEnd = (c: MusicClip) =>
  BigInt(c.timelineStartUs) + BigInt(c.outPoint) - BigInt(c.inPoint);
function extend(snapshot: TimelineSnapshot, clip: ClipSnapshot): void {
  if (end(clip) > BigInt(snapshot.composition.durationUs))
    snapshot.composition.durationUs = String(end(clip));
}
/** Takes a source out when nothing uses it any more. */
function dropUnused(s: TimelineSnapshot, clips: readonly ClipSnapshot[]): void {
  const old = new Set(clips.map((c) => c.sourceId)),
    used = new Set<string | null>([
      ...s.tracks.flatMap((t) => t.clips.map((c) => c.sourceId)),
      ...(s.captionsV1 ?? []).map((c) => c.assetId),
    ]);
  s.sources = s.sources.filter((source) => !old.has(source.id) || used.has(source.id));
}
/** Takes a whole track out, with the sources that nothing else uses. */
function removeTrack(s: TimelineSnapshot, trackId: string | undefined): void {
  const track = s.tracks.find((t) => t.id === trackId);
  if (!track) return;
  s.tracks = s.tracks.filter((t) => t !== track);
  dropUnused(s, track.clips);
}
/** A cut moves later clips to the left. What would then cover the hook goes, and so does a rest that
 * is too short to be seen. */
function settleBroll(s: TimelineSnapshot): void {
  const { brollV1 } = s,
    track = s.tracks.find((t) => t.id === brollV1?.trackId);
  if (!brollV1 || !track) return;
  const hookEnd = BigInt(brollV1.hookEndUs),
    before = track.clips;
  track.clips = before.flatMap((clip) => {
    const start = BigInt(clip.timelineStartUs),
      from = start < hookEnd ? hookEnd : start;
    if (end(clip) - from < BROLL_LIMITS.minKeptUs) return [];
    return from === start ? [clip] : [crop(clip, from, end(clip))];
  });
  const kept = new Set(track.clips.map((c) => c.id));
  track.transitions = track.transitions.filter(
    (t) => kept.has(t.fromClipId) && kept.has(t.toClipId),
  );
  dropUnused(s, before);
  if (track.clips.length) return;
  s.tracks = s.tracks.filter((t) => t !== track);
  delete s.brollV1;
}
/** An edit can part the two clips of a transition plugin or leave one of them too short. It then goes,
 * like a zoom that no clip shows any more, so a transition never stands in the way of an edit. */
function settleTransitions(s: TimelineSnapshot): void {
  const length = (clip: ClipSnapshot) => BigInt(clip.outPoint) - BigInt(clip.inPoint);
  for (const track of s.tracks)
    track.transitions = track.transitions.filter((t) => {
      if (t.kind !== "component") return true;
      const from = track.clips.find((c) => c.id === t.fromClipId),
        to = track.clips.find((c) => c.id === t.toClipId);
      return (
        from !== undefined &&
        to !== undefined &&
        end(from) === BigInt(to.timelineStartUs) &&
        BigInt(t.durationUs) <= maximumTransitionUs(length(from), length(to))
      );
    });
}
/** Removes one composition window from every track and closes the gap. */
function rippleDelete(
  s: TimelineSnapshot,
  p: { startUs: string; endUs: string; fragments: FragmentIds[] },
): void {
  const a = BigInt(p.startUs),
    b = BigInt(p.endUs),
    width = b - a,
    used = new Set<string>();
  if (b > BigInt(s.composition.durationUs))
    throw new DomainError("Delete range exceeds composition.");
  for (const track of s.tracks) {
    const original = track.clips,
      first = new Map<string, string>(),
      last = new Map<string, string>();
    track.clips = [];
    for (const clip of original) {
      const start = BigInt(clip.timelineStartUs),
        stop = end(clip);
      let pieces: ClipSnapshot[] = [];
      if (stop <= a) pieces = [clip];
      else if (start >= b) pieces = [{ ...clip, timelineStartUs: String(start - width) }];
      else if (start < a && stop > b) {
        const fragment = p.fragments.find((f) => f.clipId === clip.id);
        if (!fragment) throw new DomainError("Ripple split needs explicit fragment/effect IDs.");
        used.add(clip.id);
        const left = crop(clip, start, a),
          right = crop(clip, b, stop, fragment.rightClipId, fragment.rightEffectIds);
        right.timelineStartUs = String(a);
        pieces = [left, right];
      } else if (start < a) pieces = [crop(clip, start, a)];
      else if (stop > b) {
        const right = crop(clip, b, stop);
        right.timelineStartUs = String(a);
        pieces = [right];
      }
      if (pieces.length) {
        first.set(clip.id, pieces[0]!.id);
        last.set(clip.id, pieces[pieces.length - 1]!.id);
        track.clips.push(...pieces);
      }
    }
    track.transitions = track.transitions.flatMap((t) => {
      const from = original.find((c) => c.id === t.fromClipId)!,
        join = end(from);
      if ((join >= a && join <= b) || !last.has(t.fromClipId) || !first.has(t.toClipId)) return [];
      return [{ ...t, fromClipId: last.get(t.fromClipId)!, toClipId: first.get(t.toClipId)! }];
    });
  }
  if (used.size !== p.fragments.length) throw new DomainError("Unused ripple fragment identities.");
  s.composition.durationUs = String(BigInt(s.composition.durationUs) - width);
}
export function applyCommand(timeline: Timeline, value: unknown): AppliedEdit {
  const command = parseCommand(value);
  if (command.timelineId !== timeline.id)
    throw new DomainError("Command timeline identity differs.");
  const s = timeline.toSnapshot();
  switch (command.type) {
    case "AddTransition": {
      const { transition } = command.payload,
        { track } = locate(s, transition.fromClipId);
      track.transitions = [
        ...track.transitions.filter(
          (t) => t.fromClipId !== transition.fromClipId || t.toClipId !== transition.toClipId,
        ),
        transition,
      ];
      break;
    }
    case "AddBroll": {
      const { broll, sources, clips } = command.payload,
        { trackId } = broll;
      removeTrack(s, s.brollV1?.trackId);
      for (const source of sources) {
        const known = s.sources.find((v) => v.id === source.id);
        if (known && (known.kind !== source.kind || known.durationUs !== source.durationUs))
          throw new DomainError("A B-roll source differs from the timeline's own.");
        if (!known) s.sources.push(source);
      }
      // Above every picture, and below graphics and caption clips.
      const above = s.tracks
        .map((t) => t.kind === "video" || t.kind === "overlay")
        .lastIndexOf(true);
      s.tracks.splice(above + 1, 0, {
        id: trackId,
        timelineId: s.id,
        kind: "overlay",
        clips: clips.map(({ clipId, reframe, zoom, ...c }) => ({
          ...c,
          id: clipId,
          trackId,
          kind: "overlay",
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: BROLL_LIMITS.volumeDb,
          effects: [
            ...(reframe
              ? [{ id: reframe.effectId, clipId, kind: "reframe" as const, value: reframe.reframe }]
              : []),
            ...(zoom
              ? [{ id: zoom.effectId, clipId, kind: "zoom" as const, value: zoom.zoom }]
              : []),
          ],
        })),
        transitions: [],
      });
      s.brollV1 = broll;
      break;
    }
    case "AddMusic": {
      const { source, clips, mix } = command.payload,
        trackId = mix.music!.trackId;
      removeTrack(s, s.audioMixV1?.music?.trackId);
      const known = s.sources.find((v) => v.id === source.id);
      if (known && (known.kind !== source.kind || known.durationUs !== source.durationUs))
        throw new DomainError("Music source differs from the timeline's own.");
      if (!known) s.sources.push(source);
      if (clips.some((c) => musicEnd(c) > BigInt(s.composition.durationUs)))
        throw new DomainError("Music cannot outlast the composition.");
      s.tracks.push({
        id: trackId,
        timelineId: s.id,
        kind: "audio",
        clips: clips.map((c) => ({
          id: c.clipId,
          trackId,
          kind: "audio",
          inPoint: c.inPoint,
          outPoint: c.outPoint,
          timelineStartUs: c.timelineStartUs,
          sourceId: source.id,
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: 0,
          effects: [],
        })),
        transitions: [],
      });
      s.audioMixV1 = mix;
      break;
    }
    case "SetAudioMix": {
      const { mix } = command.payload;
      if (mix.music?.trackId !== s.audioMixV1?.music?.trackId)
        throw new DomainError("The mix has to keep the current music track.");
      s.audioMixV1 = mix;
      break;
    }
    case "AddZoom": {
      const { clipId, effectId, zoom } = command.payload,
        { clip } = locate(s, clipId);
      if (BigInt(zoom.startUs) < BigInt(clip.inPoint) || BigInt(zoom.endUs) > BigInt(clip.outPoint))
        throw new DomainError("Zoom is outside the source range of its clip.");
      clip.effects.push({ id: effectId, clipId, kind: "zoom", value: zoom });
      break;
    }
    case "AddComponent": {
      const { component, clipId, trackId, startUs, endUs } = command.payload;
      if (BigInt(endUs) > BigInt(s.composition.durationUs))
        throw new DomainError("A component cannot outlast the composition.");
      let track = s.tracks.find((t) => t.id === trackId);
      if (!track) {
        track = { id: trackId, timelineId: s.id, kind: "graphics", clips: [], transitions: [] };
        s.tracks.push(track);
      }
      if (track.kind !== "graphics") throw new DomainError("Components need a graphics track.");
      track.clips.push(
        new ComponentInstance(clipId, trackId, component.id, startUs, endUs).toSnapshot(),
      );
      s.componentsV1 = [...(s.componentsV1 ?? []), component];
      break;
    }
    case "ReframeTimeline": {
      const { aspect, clips } = command.payload,
        paths = new Map(clips.map((c) => [c.clipId, c]));
      // A zoom was planned for what the old frame shows, so in a new one it could cut the subject.
      if (s.tracks.some((t) => t.clips.some((c) => c.effects.some((e) => e.kind === "zoom"))))
        throw new DomainError("Reframe the timeline before adding zooms.");
      Object.assign(s.composition, REFRAME_ASPECTS[aspect]);
      for (const track of s.tracks) {
        if (track.kind !== "video" && track.kind !== "overlay") continue;
        for (const clip of track.clips) {
          const path = paths.get(clip.id);
          if (!path) throw new DomainError("Reframing has to cover every picture clip.");
          paths.delete(clip.id);
          clip.effects = [
            ...clip.effects.filter((e) => e.kind !== "reframe"),
            { id: path.effectId, clipId: clip.id, kind: "reframe", value: path.reframe },
          ];
        }
      }
      if (paths.size) throw new DomainError("Reframing refers to a missing picture clip.");
      break;
    }
    case "SetFontRole": {
      const { role, fontId } = command.payload;
      s.fontRolesV1 = restoreFontRoles({ ...s.fontRolesV1, [role]: fontId });
      break;
    }
    case "AddTimedCaption": {
      const caption = command.payload.caption;
      if ((s.captionsV1 ?? []).some((c) => c.id === caption.id || c.assetId === caption.assetId))
        throw new DomainError("Caption identity or source already exists.");
      s.captionsV1 = [...(s.captionsV1 ?? []), caption];
      break;
    }
    case "UpdateCaptionStyle": {
      const { captionId, style } = command.payload,
        { width, height } = s.composition;
      if (!s.captionsV1?.some((c) => c.id === captionId))
        throw new DomainError("Caption does not exist.");
      s.captionsV1 = s.captionsV1.map((c) =>
        c.id === captionId ? restyleCaptionTrack(c, style, width, height) : c,
      );
      break;
    }
    case "TrimClip": {
      const p = command.payload,
        { track, index, clip } = locate(s, p.clipId);
      track.clips[index] = crop(clip, BigInt(p.startUs), BigInt(p.endUs));
      break;
    }
    case "SplitClip": {
      const p = command.payload,
        { track, index, clip } = locate(s, p.clipId),
        at = BigInt(p.atUs);
      const left = crop(clip, BigInt(clip.timelineStartUs), at),
        right = crop(clip, at, end(clip), p.rightClipId, p.rightEffectIds);
      track.clips.splice(index, 1, left, right);
      track.transitions = track.transitions.map((t) => ({
        ...t,
        fromClipId: t.fromClipId === clip.id ? right.id : t.fromClipId,
      }));
      break;
    }
    case "MoveClip": {
      const p = command.payload,
        { track, index, clip } = locate(s, p.clipId),
        target = s.tracks.find((t) => t.id === p.trackId);
      if (!target) throw new DomainError("Command refers to a missing track.");
      // Elsewhere nothing would keep it away from the hook.
      if (track.id === s.brollV1?.trackId && target !== track)
        throw new DomainError("B-roll has to stay on its own track.");
      const moved = { ...clip, trackId: target.id, timelineStartUs: p.startUs };
      track.clips.splice(index, 1);
      target.clips.push(moved);
      extend(s, moved);
      break;
    }
    case "InsertClip": {
      const clip = command.payload.clip,
        target = s.tracks.find((t) => t.id === clip.trackId);
      if (!target) throw new DomainError("Command refers to a missing track.");
      target.clips.push(clip);
      extend(s, clip);
      break;
    }
    case "SetProperty": {
      const p = command.payload,
        { track, index, clip } = locate(s, p.clipId);
      if (p.key === "text" && clip.kind !== "caption")
        throw new DomainError("Text edits require a caption.");
      track.clips[index] = { ...clip, [p.key]: p.value };
      break;
    }
    case "AddCaption": {
      const p = command.payload,
        target = s.tracks.find((t) => t.id === p.trackId);
      if (!target) throw new DomainError("Command refers to a missing track.");
      const caption = new Caption(p.captionId, p.trackId, p.startUs, p.endUs, p.text).toSnapshot();
      target.clips.push(caption);
      extend(s, caption);
      break;
    }
    case "DeleteRange": {
      rippleDelete(s, command.payload);
      settleBroll(s);
      break;
    }
    case "RemoveRanges": {
      const p = command.payload,
        { clip } = locate(s, p.clipId),
        start = BigInt(clip.timelineStartUs),
        stop = end(clip);
      if (!clip.sourceId) throw new DomainError("Range removal needs a media clip.");
      if (p.removals.some((r) => BigInt(r.startUs) < start || BigInt(r.endUs) > stop))
        throw new DomainError("Removal is outside its clip.");
      if (
        [...p.removals.flatMap((r) => r.requested), ...p.skipped].some(
          (r) =>
            BigInt(r.startUs) < BigInt(clip.inPoint) || BigInt(r.endUs) > BigInt(clip.outPoint),
        )
      )
        throw new DomainError("Requested range is outside its clip.");
      // Last first: the earlier removals keep their coordinates, and a clip that several removals
      // split keeps its ID on the leftmost piece, so fragments always name original clips.
      for (const removal of [...p.removals].reverse()) rippleDelete(s, removal);
      settleBroll(s);
      break;
    }
  }
  // Only now: a cut names the effects of the original clips, also the ones it leaves unused.
  const shown = (clip: ClipSnapshot) => (e: ClipSnapshot["effects"][number]) =>
    e.kind !== "zoom" || zoomOverlaps(e.value, clip.inPoint, clip.outPoint);
  for (const track of s.tracks)
    track.clips = track.clips.map((c) =>
      c.effects.every(shown(c)) ? c : { ...c, effects: c.effects.filter(shown(c)) },
    );
  // A cut can take the last clip of a component out.
  const kept = new Set(s.tracks.flatMap((track) => track.clips.map((c) => c.componentId)));
  if (s.componentsV1) s.componentsV1 = s.componentsV1.filter((c) => kept.has(c.id));
  // A new transition that does not fit is an error of its command.
  if (command.type !== "AddTransition") settleTransitions(s);
  // Construct everything before returning or updating a bus: failures cannot publish partial state.
  const result = Timeline.restore(s);
  return Object.freeze({
    timeline: result,
    command,
    inverse: restoreCommand(result, timeline),
  });
}
/**
 * Brings `current` back to `target` exactly when `applyInverse` runs it. It is the inverse of an
 * edit, and also how a stored version returns.
 */
export function restoreCommand(current: Timeline, target: Timeline): InverseCommand {
  return freeze({
    schemaVersion: newestVersion(timelineVersion(target), timelineVersion(current)),
    type: "RestoreTimeline" as const,
    expected: current.toSnapshot(),
    restore: target.toSnapshot(),
  });
}
export function applyInverse(timeline: Timeline, value: unknown): Timeline {
  const d = object(value, ["schemaVersion", "type", "expected", "restore"]);
  if (d.type !== "RestoreTimeline") throw new DomainError("Unsupported inverse command.");
  const expected = Timeline.restore(d.expected),
    restore = Timeline.restore(d.restore);
  requireVersion(
    d.schemaVersion,
    newestVersion(timelineVersion(expected), timelineVersion(restore)),
  );
  if (
    restore.id !== timeline.id ||
    restore.projectId !== timeline.projectId ||
    JSON.stringify(expected.toSnapshot()) !== JSON.stringify(timeline.toSnapshot())
  )
    throw new DomainError("Inverse state precondition differs.");
  return restore;
}
export function parseCommandLog(value: unknown): CommandLog {
  const d = object(typeof value === "string" ? JSON.parse(value) : value, [
    "schemaVersion",
    "timelineId",
    "commands",
  ]);
  requireVersion(d.schemaVersion, 1);
  const commands = list(d.commands);
  if (commands.length > 1000) throw new DomainError("Command log exceeds its explicit bound.");
  const parsed = commands.map((command, index) => {
    try {
      return parseCommand(command);
    } catch {
      throw new DomainError(`Replay failed at command index ${index}: malformed command.`);
    }
  });
  const schemaVersion = requireVersion(
    d.schemaVersion,
    newestVersion(...parsed.map(commandDocument)),
  );
  const timelineId = id(d.timelineId),
    seen = new Set<string>();
  parsed.forEach((command, index) => {
    if (seen.has(command.id) || command.timelineId !== timelineId)
      throw new DomainError(`Replay failed at command index ${index}: command identity differs.`);
    seen.add(command.id);
  });
  return freeze({ schemaVersion, timelineId, commands: parsed });
}
export function replay(snapshot: Timeline | TimelineSnapshot, log: unknown): Timeline {
  let current = snapshot instanceof Timeline ? snapshot : Timeline.restore(snapshot);
  const data = parseCommandLog(log);
  if (data.timelineId !== current.id) throw new DomainError("Log snapshot identity differs.");
  for (let index = 0; index < data.commands.length; index++) {
    try {
      current = applyCommand(current, data.commands[index]).timeline;
    } catch {
      throw new DomainError(`Replay failed at command index ${index}: invalid edit.`);
    }
  }
  return current;
}
export class CommandBus {
  private current: Timeline;
  private baseline: TimelineSnapshot;
  private entries: readonly HistoryEntry[] = [];
  private cursor = 0;
  readonly maxEntries: number;
  constructor(snapshot: Timeline, maxEntries = 100) {
    this.current = Timeline.restore(snapshot.toSnapshot());
    this.baseline = this.current.toSnapshot();
    this.maxEntries = numeric(maxEntries, 1, 1000, true);
  }
  get timeline(): Timeline {
    return this.current;
  }
  get history(): readonly HistoryEntry[] {
    return Object.freeze(this.entries.slice(0, this.cursor));
  }
  get canUndo(): boolean {
    return this.cursor > 0;
  }
  get canRedo(): boolean {
    return this.cursor < this.entries.length;
  }
  apply(value: unknown): Timeline {
    const applied = applyCommand(this.current, value);
    const next = this.entries.slice(0, this.cursor);
    if (next.some((e) => e.command.id === applied.command.id))
      throw new DomainError("Duplicate command ID.");
    next.push(freeze({ command: applied.command, inverse: applied.inverse }));
    let baseline = this.baseline;
    if (next.length > this.maxEntries) baseline = next.shift()!.inverse.expected;
    this.entries = Object.freeze(next);
    this.baseline = baseline;
    this.cursor = next.length;
    this.current = applied.timeline;
    return this.current;
  }
  undo(): Timeline {
    if (!this.canUndo) return this.current;
    const restored = applyInverse(this.current, this.entries[this.cursor - 1]!.inverse);
    this.current = restored;
    this.cursor--;
    return restored;
  }
  redo(): Timeline {
    if (!this.canRedo) return this.current;
    const entry = this.entries[this.cursor]!,
      applied = applyCommand(this.current, entry.command);
    if (JSON.stringify(applied.inverse) !== JSON.stringify(entry.inverse))
      throw new DomainError("Redo history differs.");
    this.current = applied.timeline;
    this.cursor++;
    return this.current;
  }
  commandLog(): CommandLog {
    return freeze({
      schemaVersion: newestVersion(...this.entries.map((e) => commandDocument(e.command))),
      timelineId: this.current.id,
      commands: this.entries.slice(0, this.cursor).map((e) => e.command),
    });
  }
  snapshot(): TimelineSnapshot {
    return Timeline.restore(this.baseline).toSnapshot();
  }
  serializeHistory(): string {
    return JSON.stringify(
      canonical({
        schemaVersion: newestVersion(
          timelineVersion(Timeline.restore(this.baseline)),
          ...this.entries.map((e) => commandDocument(e.command)),
        ),
        snapshot: this.baseline,
        entries: this.entries,
        cursor: this.cursor,
        maxEntries: this.maxEntries,
      }),
    );
  }
  static restoreHistory(value: unknown): CommandBus {
    const d = object(typeof value === "string" ? JSON.parse(value) : value, [
      "schemaVersion",
      "snapshot",
      "entries",
      "cursor",
      "maxEntries",
    ]);
    requireVersion(d.schemaVersion, 1);
    const bus = new CommandBus(Timeline.restore(d.snapshot), numeric(d.maxEntries, 1, 1000, true)),
      entries = list(d.entries);
    if (entries.length > bus.maxEntries)
      throw new DomainError("History exceeds its explicit bound.");
    const cursor = numeric(d.cursor, 0, entries.length, true);
    requireVersion(d.schemaVersion, timelineVersion(bus.current));
    let current = bus.current;
    const checked: HistoryEntry[] = [];
    for (let index = 0; index < entries.length; index++) {
      try {
        const e = object(entries[index], ["command", "inverse"]),
          applied = applyCommand(current, e.command);
        requireVersion(d.schemaVersion, commandDocument(applied.command));
        const before = applyInverse(applied.timeline, e.inverse);
        if (JSON.stringify(before.toSnapshot()) !== JSON.stringify(current.toSnapshot()))
          throw new DomainError("History inverse differs.");
        if (JSON.stringify(canonical(e.inverse)) !== JSON.stringify(canonical(applied.inverse)))
          throw new DomainError("History inverse differs.");
        unique([...checked.map((entry) => entry.command.id), applied.command.id]);
        checked.push(freeze({ command: applied.command, inverse: applied.inverse }));
        current = applied.timeline;
      } catch {
        throw new DomainError(`History failed at command index ${index}.`);
      }
    }
    bus.entries = Object.freeze(checked);
    bus.cursor = cursor;
    bus.current =
      cursor === 0
        ? Timeline.restore(bus.baseline)
        : Timeline.restore(checked[cursor - 1]!.inverse.expected);
    return bus;
  }
}
