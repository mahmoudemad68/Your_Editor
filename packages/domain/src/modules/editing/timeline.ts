/** Canonical Editing values. Half-open, exclusive tracks; source playback is 1:1. */
import { type Instant, instant } from "../../kernel/clock.js";
import { DomainError } from "../../kernel/error.js";
import {
  clipId,
  effectId,
  mediaAssetId,
  projectId,
  timelineId,
  trackId,
  uuidV7,
  componentId,
  type ClipId,
  type EffectId,
  type ProjectId,
  type TimelineId,
  type TrackId,
  type UuidV7,
  type MediaAssetId,
  type ComponentId,
} from "../../kernel/id.js";
import { microseconds, frameRate, type Microseconds, type FrameRate } from "../../kernel/time.js";
import { object, list, numeric, text, unique } from "./validation.js";
import {
  validateCaptionTracks,
  validateCaptionReadability,
  type CaptionTrackV1,
} from "./captions.js";
import {
  MAX_TIMELINE_REFRAME_POINTS,
  REFRAME_ASPECTS,
  reframeCovers,
  reframePoints,
  restoreReframe,
  type ReframeV1,
} from "./reframe.js";
import { restoreFontRoles, type FontRolesV1 } from "./font-roles.js";
import { restoreAudioMix, type AudioMixV1 } from "./audio-mix.js";
import { restoreBroll, type BrollV1 } from "./broll.js";
import { MAX_TIMELINE_ZOOMS, restoreZoom, zoomOverlaps, type ZoomV1 } from "./zoom.js";
import {
  MAX_TIMELINE_COMPONENTS,
  restoreComponentInstance,
  type ComponentInstanceV1,
  type ComponentReferenceV1,
} from "./component-instance.js";
import {
  MAX_TIMELINE_TRANSITIONS,
  maximumTransitionUs,
  restoreTransitionComponent,
  transitionSound,
  type TransitionSound,
} from "./transition.js";

export const trackKinds = Object.freeze([
  "video",
  "overlay",
  "graphics",
  "caption",
  "audio",
] as const);
export type TrackKind = (typeof trackKinds)[number];
export function trackKind(value: unknown): TrackKind {
  if (!trackKinds.includes(value as TrackKind)) throw new DomainError("Unsupported track kind.");
  return value as TrackKind;
}
export interface Composition {
  readonly width: number;
  readonly height: number;
  readonly frameRate: FrameRate;
  readonly durationUs: Microseconds;
}
export interface TimelineSource {
  readonly id: string;
  readonly kind: "video" | "audio" | "image";
  readonly durationUs: bigint | string;
}
export interface SourceSnapshot {
  id: string;
  kind: "video" | "audio" | "image";
  durationUs: string;
}
export type EffectSnapshot = { id: string; clipId: string } & EffectParameters;
type EffectParameters =
  | { kind: "opacity"; value: number }
  | { kind: "gain"; value: number }
  /** Keyframed crop path (US-310). Needs project, log and history version 1.3.0. */
  | { kind: "reframe"; value: ReframeV1 }
  /** Zoom or punch-in (US-311). Needs project, log and history version 1.6.0. */
  | { kind: "zoom"; value: ZoomV1 };
export type TransitionSnapshot = {
  id: string;
  fromClipId: string;
  toClipId: string;
  durationUs: string;
} & (
  | { kind: "cut" | "dissolve" }
  /** A transition plugin (US-403). Needs document version 1.9.0. */
  | { kind: "component"; component: ComponentReferenceV1; sound: TransitionSound }
);
export interface ClipSnapshot {
  id: string;
  trackId: string;
  kind: TrackKind;
  inPoint: string;
  outPoint: string;
  timelineStartUs: string;
  sourceId: string | null;
  text: string | null;
  componentId: string | null;
  opacity: number;
  volumeDb: number;
  effects: EffectSnapshot[];
}
export interface TrackSnapshot {
  id: string;
  timelineId: string;
  kind: TrackKind;
  clips: ClipSnapshot[];
  transitions: TransitionSnapshot[];
}
export interface TimelineSnapshot {
  captionsV1?: CaptionTrackV1[];
  /** Voice level, music bed and ducking (US-314). Needs document version 1.4.0. */
  audioMixV1?: AudioMixV1;
  /** Fonts by kind of text (US-407). Needs document version 1.5.0. */
  fontRolesV1?: FontRolesV1;
  /** Components of the graphics clips (US-401). Needs document version 1.7.0. */
  componentsV1?: ComponentInstanceV1[];
  /** The B-roll track and the hook it leaves free (US-413). Needs document version 1.8.0. */
  brollV1?: BrollV1;
  id: string;
  projectId: string;
  createdAt: string;
  composition: {
    width: number;
    height: number;
    frameRate: { numerator: string; denominator: string };
    durationUs: string;
  };
  sources: SourceSnapshot[];
  tracks: TrackSnapshot[];
}

export class Effect {
  readonly id: EffectId;
  readonly clipId: ClipId;
  readonly kind: EffectSnapshot["kind"];
  readonly value: EffectSnapshot["value"];
  constructor(
    id: string,
    clip: string,
    kind: EffectSnapshot["kind"] = "opacity",
    value: EffectSnapshot["value"] = 1,
  ) {
    this.id = effectId(id);
    this.clipId = clipId(clip);
    if (kind !== "opacity" && kind !== "gain" && kind !== "reframe" && kind !== "zoom")
      throw new DomainError("Unsupported effect kind.");
    this.kind = kind;
    this.value =
      kind === "reframe"
        ? freeze(restoreReframe(value))
        : kind === "zoom"
          ? freeze(restoreZoom(value))
          : numeric(value, kind === "opacity" ? 0 : -60, kind === "opacity" ? 1 : 12);
    Object.freeze(this);
  }
  static create(id: EffectId, clip: ClipId): Effect {
    return new Effect(id, clip);
  }
  /** The crop path, or null for another effect. */
  get reframe(): ReframeV1 | null {
    return this.kind === "reframe" ? (this.value as ReframeV1) : null;
  }
  /** The zoom, or null for another effect. */
  get zoom(): ZoomV1 | null {
    return this.kind === "zoom" ? (this.value as ZoomV1) : null;
  }
  toSnapshot(): EffectSnapshot {
    return {
      id: this.id,
      clipId: this.clipId,
      kind: this.kind,
      value: structuredClone(this.value),
    } as EffectSnapshot;
  }
  static restore(value: unknown): Effect {
    const d = object(value, ["id", "clipId", "kind", "value"]);
    return new Effect(
      text(d.id),
      text(d.clipId),
      d.kind as EffectSnapshot["kind"],
      d.value as EffectSnapshot["value"],
    );
  }
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export interface ClipOptions {
  kind?: TrackKind;
  timelineStartUs?: bigint | string;
  sourceId?: string | null;
  text?: string | null;
  componentId?: string | null;
  opacity?: number;
  volumeDb?: number;
  effects?: readonly Effect[];
}
export class Clip {
  readonly id: ClipId;
  readonly trackId: TrackId;
  readonly inPoint: Microseconds;
  readonly outPoint: Microseconds;
  readonly kind: TrackKind;
  readonly timelineStartUs: Microseconds;
  readonly sourceId: MediaAssetId | null;
  readonly text: string | null;
  readonly componentId: ComponentId | null;
  readonly opacity: number;
  readonly volumeDb: number;
  readonly effects: readonly Effect[];
  constructor(
    id: string,
    track: string,
    inPoint: bigint | string,
    outPoint: bigint | string,
    options: ClipOptions = {},
  ) {
    object(
      options,
      [],
      [
        "kind",
        "timelineStartUs",
        "sourceId",
        "text",
        "componentId",
        "opacity",
        "volumeDb",
        "effects",
      ],
    );
    this.id = clipId(id);
    this.trackId = trackId(track);
    this.inPoint = microseconds(inPoint);
    this.outPoint = microseconds(outPoint);
    if (this.outPoint <= this.inPoint) throw new DomainError("Clip duration must be positive.");
    this.kind = trackKind(options.kind === undefined ? "video" : options.kind);
    this.timelineStartUs = microseconds(
      options.timelineStartUs === undefined ? 0n : options.timelineStartUs,
    );
    this.sourceId = options.sourceId == null ? null : mediaAssetId(options.sourceId);
    this.text = options.text == null ? null : text(options.text);
    this.componentId = options.componentId == null ? null : componentId(options.componentId);
    if (
      this.kind === "caption" ? this.text === null || this.componentId !== null : this.text !== null
    )
      throw new DomainError("Caption text is required only on caption clips.");
    if (this.kind === "graphics" ? this.componentId === null : this.componentId !== null)
      throw new DomainError("Graphics require a canonical Component reference.");
    if (
      ["caption", "graphics"].includes(this.kind) &&
      (this.sourceId !== null || this.inPoint !== 0n)
    )
      throw new DomainError("Caption/graphics ranges are intrinsic, not media source ranges.");
    this.opacity = numeric(options.opacity === undefined ? 1 : options.opacity, 0, 1);
    this.volumeDb = numeric(options.volumeDb === undefined ? 0 : options.volumeDb, -60, 12);
    this.effects = Object.freeze(
      (options.effects === undefined ? [] : options.effects).map((effect) => {
        if (!(effect instanceof Effect) || effect.clipId !== this.id)
          throw new DomainError("Invalid clip effect relation.");
        return new Effect(effect.id, effect.clipId, effect.kind, effect.value);
      }),
    );
    unique(this.effects.map((effect) => effect.id));
    const paths = this.effects.flatMap((effect) => effect.reframe ?? []);
    if (
      paths.length > 1 ||
      (paths.length && this.kind !== "video" && this.kind !== "overlay") ||
      paths.some((path) => !reframeCovers(path, this.inPoint, this.outPoint))
    )
      throw new DomainError("A picture clip takes one reframe path that covers its source range.");
    const zooms = this.effects.flatMap((effect) => effect.zoom ?? []);
    if (
      (zooms.length && this.kind !== "video" && this.kind !== "overlay") ||
      zooms.some((zoom) => !zoomOverlaps(zoom, this.inPoint, this.outPoint)) ||
      zooms
        .sort((a, b) => Number(BigInt(a.startUs) - BigInt(b.startUs)))
        .some((zoom, i) => i > 0 && zoomOverlaps(zoom, zooms[i - 1]!.startUs, zooms[i - 1]!.endUs))
    )
      throw new DomainError("Zooms need a picture clip that shows them, one at a time.");
    Object.freeze(this);
  }
  get durationUs(): Microseconds {
    return this.outPoint - this.inPoint;
  }
  get timelineEndUs(): Microseconds {
    return this.timelineStartUs + this.durationUs;
  }
  static create(
    id: ClipId,
    track: TrackId,
    start: bigint | string,
    end: bigint | string,
    options: ClipOptions = {},
  ): Clip {
    return new Clip(id, track, start, end, options);
  }
  toSnapshot(): ClipSnapshot {
    return {
      id: this.id,
      trackId: this.trackId,
      kind: this.kind,
      inPoint: String(this.inPoint),
      outPoint: String(this.outPoint),
      timelineStartUs: String(this.timelineStartUs),
      sourceId: this.sourceId,
      text: this.text,
      componentId: this.componentId,
      opacity: this.opacity,
      volumeDb: this.volumeDb,
      effects: this.effects.map((e) => e.toSnapshot()),
    };
  }
  static restore(value: unknown): Clip {
    const d = object(value, [
      "id",
      "trackId",
      "kind",
      "inPoint",
      "outPoint",
      "timelineStartUs",
      "sourceId",
      "text",
      "componentId",
      "opacity",
      "volumeDb",
      "effects",
    ]);
    for (const key of ["sourceId", "text", "componentId"]) if (d[key] !== null) text(d[key]);
    return new Clip(text(d.id), text(d.trackId), d.inPoint as string, d.outPoint as string, {
      kind: trackKind(d.kind),
      timelineStartUs: d.timelineStartUs as string,
      sourceId: d.sourceId as string | null,
      text: d.text as string | null,
      componentId: d.componentId as string | null,
      opacity: numeric(d.opacity, 0, 1),
      volumeDb: numeric(d.volumeDb, -60, 12),
      effects: list(d.effects).map(Effect.restore),
    });
  }
}
export class AudioClip extends Clip {
  constructor(
    id: string,
    track: string,
    source: string,
    start: bigint | string,
    end: bigint | string,
    placement: bigint | string = 0n,
  ) {
    super(id, track, start, end, { kind: "audio", sourceId: source, timelineStartUs: placement });
  }
}
export class Caption extends Clip {
  constructor(
    id: string,
    track: string,
    start: bigint | string,
    end: bigint | string,
    content: string,
  ) {
    const a = microseconds(start),
      b = microseconds(end);
    super(id, track, 0n, b - a, { kind: "caption", text: content, timelineStartUs: a });
  }
}
export class ComponentInstance extends Clip {
  constructor(
    id: string,
    track: string,
    component: string,
    start: bigint | string,
    end: bigint | string,
  ) {
    const a = microseconds(start),
      b = microseconds(end);
    super(id, track, 0n, b - a, { kind: "graphics", componentId: component, timelineStartUs: a });
  }
}
export class Transition {
  readonly id: UuidV7;
  readonly fromClipId: ClipId;
  readonly toClipId: ClipId;
  readonly kind: TransitionSnapshot["kind"];
  readonly durationUs: Microseconds;
  /** What a transition plugin draws and does to the sound. Null for the other kinds. */
  readonly plugin: Readonly<{ component: ComponentReferenceV1; sound: TransitionSound }> | null;
  constructor(
    id: string,
    from: string,
    to: string,
    kind: TransitionSnapshot["kind"],
    duration: bigint | string,
    plugin: Transition["plugin"] = null,
  ) {
    this.id = uuidV7(id);
    this.fromClipId = clipId(from);
    this.toClipId = clipId(to);
    this.durationUs = microseconds(duration);
    if (
      this.fromClipId === this.toClipId ||
      !["cut", "dissolve", "component"].includes(kind) ||
      (kind === "cut" ? this.durationUs !== 0n : this.durationUs === 0n) ||
      (kind === "component") !== (plugin !== null)
    )
      throw new DomainError("Invalid transition kind, pair or duration.");
    this.kind = kind;
    this.plugin =
      plugin &&
      freeze({
        component: restoreTransitionComponent(plugin.component),
        sound: transitionSound(plugin.sound),
      });
    Object.freeze(this);
  }
  toSnapshot(): TransitionSnapshot {
    return {
      id: this.id,
      fromClipId: this.fromClipId,
      toClipId: this.toClipId,
      kind: this.kind,
      durationUs: String(this.durationUs),
      ...structuredClone(this.plugin),
    } as TransitionSnapshot;
  }
  static restore(value: unknown): Transition {
    const common = ["id", "fromClipId", "toClipId", "kind", "durationUs"],
      isPlugin = (value as { kind?: unknown } | null)?.kind === "component",
      d = object(value, isPlugin ? [...common, "component", "sound"] : common);
    return new Transition(
      text(d.id),
      text(d.fromClipId),
      text(d.toClipId),
      d.kind as TransitionSnapshot["kind"],
      d.durationUs as string,
      isPlugin
        ? { component: d.component as ComponentReferenceV1, sound: d.sound as TransitionSound }
        : null,
    );
  }
}
export class Track {
  readonly id: TrackId;
  readonly timelineId: TimelineId;
  readonly kind: TrackKind;
  readonly clips: readonly Clip[];
  readonly transitions: readonly Transition[];
  constructor(
    id: string,
    timeline: string,
    kind: TrackKind = "video",
    clips: readonly Clip[] = [],
    transitions: readonly Transition[] = [],
  ) {
    this.id = trackId(id);
    this.timelineId = timelineId(timeline);
    this.kind = trackKind(kind);
    this.clips = Object.freeze(
      clips
        .map((clip) => {
          if (!(clip instanceof Clip) || clip.trackId !== this.id || clip.kind !== this.kind)
            throw new DomainError("Invalid clip/track relation.");
          return Clip.restore(clip.toSnapshot());
        })
        .sort((a, b) =>
          a.timelineStartUs < b.timelineStartUs
            ? -1
            : a.timelineStartUs > b.timelineStartUs
              ? 1
              : a.id.localeCompare(b.id),
        ),
    );
    unique(this.clips.map((clip) => clip.id));
    for (let i = 1; i < this.clips.length; i++)
      if (this.clips[i]!.timelineStartUs < this.clips[i - 1]!.timelineEndUs)
        throw new DomainError("Same-track overlap is illegal; use separate tracks.");
    this.transitions = Object.freeze(
      transitions.map((transition) => {
        if (!(transition instanceof Transition)) throw new DomainError("Invalid transition.");
        const from = this.clips.findIndex((clip) => clip.id === transition.fromClipId),
          to = this.clips[from + 1];
        if (
          from < 0 ||
          !to ||
          to.id !== transition.toClipId ||
          this.clips[from]!.timelineEndUs !== to.timelineStartUs ||
          transition.durationUs > this.clips[from]!.durationUs ||
          transition.durationUs > to.durationUs ||
          (transition.plugin &&
            transition.durationUs >
              maximumTransitionUs(this.clips[from]!.durationUs, to.durationUs)) ||
          !["video", "overlay"].includes(this.kind)
        )
          throw new DomainError(
            "Transitions require adjacent touching visual clips and bounded duration.",
          );
        return Transition.restore(transition.toSnapshot());
      }),
    );
    unique(this.transitions.map((transition) => transition.id));
    // UUID spellings are canonical, so this ordered join key is unambiguous.
    unique(this.transitions.map((transition) => `${transition.fromClipId}/${transition.toClipId}`));
    Object.freeze(this);
  }
  static create(
    id: TrackId,
    timeline: TimelineId,
    kind: TrackKind = "video",
    clips: readonly Clip[] = [],
    transitions: readonly Transition[] = [],
  ): Track {
    return new Track(id, timeline, kind, clips, transitions);
  }
  toSnapshot(): TrackSnapshot {
    return {
      id: this.id,
      timelineId: this.timelineId,
      kind: this.kind,
      clips: this.clips.map((c) => c.toSnapshot()),
      transitions: this.transitions.map((t) => t.toSnapshot()),
    };
  }
  static restore(value: unknown): Track {
    const d = object(value, ["id", "timelineId", "kind", "clips", "transitions"]);
    return new Track(
      text(d.id),
      text(d.timelineId),
      trackKind(d.kind),
      list(d.clips).map(Clip.restore),
      list(d.transitions).map(Transition.restore),
    );
  }
}
const zoomCount = (tracks: readonly Track[]) =>
  tracks.flatMap((t) => t.clips.flatMap((c) => c.effects.filter((e) => e.zoom))).length;
const pluginCount = (tracks: readonly Track[]) =>
  tracks.flatMap((t) => t.transitions.filter((transition) => transition.plugin)).length;
export interface TimelineOptions {
  captionsV1?: readonly CaptionTrackV1[];
  audioMixV1?: AudioMixV1;
  fontRolesV1?: FontRolesV1;
  componentsV1?: readonly ComponentInstanceV1[];
  brollV1?: BrollV1;
  composition?: Composition;
  sources?: readonly TimelineSource[];
  tracks?: readonly Track[];
}
export class Timeline {
  readonly captionsV1: readonly CaptionTrackV1[];
  readonly audioMixV1: AudioMixV1 | null;
  readonly fontRolesV1: Readonly<FontRolesV1> | null;
  readonly componentsV1: readonly ComponentInstanceV1[];
  readonly brollV1: Readonly<BrollV1> | null;
  readonly id: TimelineId;
  readonly projectId: ProjectId;
  readonly createdAt: Instant;
  readonly composition: Composition;
  readonly sources: readonly Readonly<{
    id: MediaAssetId;
    kind: "video" | "audio" | "image";
    durationUs: Microseconds;
  }>[];
  readonly tracks: readonly Track[];
  constructor(
    id: string,
    project: string,
    createdAt: Instant | string,
    options: TimelineOptions = {},
  ) {
    object(
      options,
      [],
      [
        "composition",
        "sources",
        "tracks",
        "captionsV1",
        "audioMixV1",
        "fontRolesV1",
        "componentsV1",
        "brollV1",
      ],
    );
    this.id = timelineId(id);
    this.projectId = projectId(project);
    this.createdAt = instant(createdAt);
    const comp =
      options.composition === undefined
        ? {
            width: 1920,
            height: 1080,
            frameRate: frameRate(30n, 1n),
            durationUs: 0n,
          }
        : options.composition;
    object(comp, ["width", "height", "frameRate", "durationUs"]);
    object(comp.frameRate, ["numerator", "denominator"]);
    const rate = frameRate(comp.frameRate.numerator, comp.frameRate.denominator);
    if (rate.numerator > 60n * rate.denominator)
      throw new DomainError("Composition rate exceeds 60fps.");
    this.composition = Object.freeze({
      width: numeric(comp.width, 1, 16384, true),
      height: numeric(comp.height, 1, 16384, true),
      frameRate: rate,
      durationUs: microseconds(comp.durationUs),
    });
    this.sources = Object.freeze(
      (options.sources === undefined ? [] : options.sources)
        .map((source) => {
          object(source, ["id", "kind", "durationUs"]);
          const duration = microseconds(source.durationUs);
          if (duration === 0n || !["video", "audio", "image"].includes(source.kind))
            throw new DomainError("Invalid source kind or duration.");
          return Object.freeze({
            id: mediaAssetId(source.id),
            kind: source.kind,
            durationUs: duration,
          });
        })
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    unique(this.sources.map((source) => source.id));
    this.tracks = Object.freeze(
      (options.tracks === undefined ? [] : options.tracks).map((track) => {
        if (!(track instanceof Track) || track.timelineId !== this.id)
          throw new DomainError("Invalid track/timeline relation.");
        return Track.restore(track.toSnapshot());
      }),
    );
    const paths = this.tracks.flatMap((track) =>
        track.clips.flatMap((clip) => clip.effects.flatMap((effect) => effect.reframe ?? [])),
      ),
      { width, height } = this.composition;
    if (
      paths.reduce((sum, path) => sum + reframePoints(path), 0) > MAX_TIMELINE_REFRAME_POINTS ||
      paths.some(({ aspect }) => {
        const target = REFRAME_ASPECTS[aspect];
        return width * target.height !== height * target.width;
      })
    )
      throw new DomainError("Reframe paths exceed their bound or differ from the composition.");
    if (zoomCount(this.tracks) > MAX_TIMELINE_ZOOMS)
      throw new DomainError("Zooms exceed their explicit bound.");
    if (pluginCount(this.tracks) > MAX_TIMELINE_TRANSITIONS)
      throw new DomainError("Transitions exceed their explicit bound.");
    const ids: string[] = [this.id];
    for (const track of this.tracks) {
      ids.push(track.id);
      for (const transition of track.transitions) ids.push(transition.id);
      for (const clip of track.clips) {
        ids.push(clip.id, ...clip.effects.map((effect) => effect.id));
        if (clip.timelineEndUs > this.composition.durationUs)
          throw new DomainError("Clip exceeds composition duration.");
        if (["video", "overlay", "audio"].includes(clip.kind)) {
          const source = this.sources.find((asset) => asset.id === clip.sourceId);
          if (
            !source ||
            clip.outPoint > source.durationUs ||
            (clip.kind === "audio"
              ? !["video", "audio"].includes(source.kind)
              : !["video", "image"].includes(source.kind))
          )
            throw new DomainError("Invalid media source range or kind.");
        }
      }
    }
    unique(ids);
    this.captionsV1 = validateCaptionTracks(options.captionsV1 ?? []);
    for (const caption of this.captionsV1) {
      const source = this.sources.find((s) => s.id === caption.assetId);
      if (!source || String(source.durationUs) !== caption.sourceDurationUs)
        throw new DomainError("Caption source identity or duration differs.");
      validateCaptionReadability(caption, this.composition.width, this.composition.height);
      ids.push(caption.id);
    }
    unique(ids);
    freeze(this.captionsV1);
    this.audioMixV1 =
      options.audioMixV1 === undefined ? null : freeze(restoreAudioMix(options.audioMixV1));
    this.checkMusic();
    this.fontRolesV1 =
      options.fontRolesV1 === undefined ? null : freeze(restoreFontRoles(options.fontRolesV1));
    this.componentsV1 = freeze((options.componentsV1 ?? []).map(restoreComponentInstance));
    const shown = new Set(this.tracks.flatMap((t) => t.clips.map((c) => String(c.componentId))));
    if (
      this.componentsV1.length > MAX_TIMELINE_COMPONENTS ||
      this.componentsV1.some((component) => !shown.has(component.id))
    )
      throw new DomainError("Components are bounded, and a graphics clip shows each of them.");
    unique([...ids, ...this.componentsV1.map((component) => component.id)]);
    this.brollV1 = options.brollV1 === undefined ? null : freeze(restoreBroll(options.brollV1));
    this.checkBroll();
    Object.freeze(this);
  }
  /** Holds for every way a timeline can change, so no later edit can put B-roll over the hook. */
  private checkBroll(): void {
    if (!this.brollV1) return;
    const { trackId, hookEndUs } = this.brollV1,
      track = this.tracks.find((t) => t.id === trackId);
    if (track?.kind !== "overlay" || !track.clips.length)
      throw new DomainError("B-roll needs its own overlay track.");
    if (track.clips.some((c) => c.timelineStartUs < BigInt(hookEndUs)))
      throw new DomainError("B-roll cannot cover the hook.");
  }
  private checkMusic(): void {
    const music = this.audioMixV1?.music;
    if (!music) return;
    if (!this.tracks.some((t) => t.id === music.trackId && t.kind === "audio"))
      throw new DomainError("The music bed needs its own audio track.");
    for (const speech of music.ducking?.speech ?? []) {
      const source = this.sources.find((s) => s.id === speech.assetId),
        last = speech.regions.at(-1);
      if (!source || (last && BigInt(last.endUs) > source.durationUs))
        throw new DomainError("Speech evidence is outside its source.");
    }
  }
  static create(
    id: TimelineId,
    project: ProjectId,
    createdAt: Instant,
    options: TimelineOptions = {},
  ): Timeline {
    return new Timeline(id, project, createdAt, options);
  }
  toSnapshot(): TimelineSnapshot {
    return {
      ...(this.captionsV1.length
        ? { captionsV1: structuredClone(this.captionsV1) as CaptionTrackV1[] }
        : {}),
      ...(this.audioMixV1 ? { audioMixV1: structuredClone(this.audioMixV1) } : {}),
      ...(this.fontRolesV1 ? { fontRolesV1: { ...this.fontRolesV1 } } : {}),
      ...(this.componentsV1.length
        ? { componentsV1: structuredClone(this.componentsV1) as ComponentInstanceV1[] }
        : {}),
      ...(this.brollV1 ? { brollV1: { ...this.brollV1 } } : {}),
      id: this.id,
      projectId: this.projectId,
      createdAt: String(this.createdAt),
      composition: {
        width: this.composition.width,
        height: this.composition.height,
        frameRate: {
          numerator: String(this.composition.frameRate.numerator),
          denominator: String(this.composition.frameRate.denominator),
        },
        durationUs: String(this.composition.durationUs),
      },
      sources: this.sources.map((s) => ({
        id: s.id,
        kind: s.kind,
        durationUs: String(s.durationUs),
      })),
      tracks: this.tracks.map((t) => t.toSnapshot()),
    };
  }
  static restore(value: unknown): Timeline {
    const d = object(
        value,
        ["id", "projectId", "createdAt", "composition", "sources", "tracks"],
        ["captionsV1", "audioMixV1", "fontRolesV1", "componentsV1", "brollV1"],
      ),
      c = object(d.composition, ["width", "height", "frameRate", "durationUs"]),
      f = object(c.frameRate, ["numerator", "denominator"]);
    return new Timeline(text(d.id), text(d.projectId), text(d.createdAt), {
      ...(d.captionsV1 === undefined
        ? {}
        : { captionsV1: validateCaptionTracks(list(d.captionsV1)) }),
      ...(d.audioMixV1 === undefined ? {} : { audioMixV1: restoreAudioMix(d.audioMixV1) }),
      ...(d.fontRolesV1 === undefined ? {} : { fontRolesV1: restoreFontRoles(d.fontRolesV1) }),
      ...(d.componentsV1 === undefined
        ? {}
        : { componentsV1: list(d.componentsV1).map(restoreComponentInstance) }),
      ...(d.brollV1 === undefined ? {} : { brollV1: restoreBroll(d.brollV1) }),
      composition: {
        width: c.width as number,
        height: c.height as number,
        frameRate: frameRate(
          microseconds(f.numerator as string),
          microseconds(f.denominator as string),
        ),
        durationUs: microseconds(c.durationUs as string),
      },
      sources: list(d.sources).map((s) => {
        const v = object(s, ["id", "kind", "durationUs"]);
        return {
          id: text(v.id),
          kind: v.kind as "video" | "audio" | "image",
          durationUs: microseconds(v.durationUs as string),
        };
      }),
      tracks: list(d.tracks).map(Track.restore),
    });
  }
}

/**
 * Version of every document that carries a timeline snapshot. 1.2.0 is only needed by logs and
 * histories with range removals (US-309): a project keeps the result, not the command.
 */
export type TimelineDocumentVersion =
  1 | "1.1.0" | "1.2.0" | "1.3.0" | "1.4.0" | "1.5.0" | "1.6.0" | "1.7.0" | "1.8.0" | "1.9.0";
/** Oldest first. Only the order counts, so numbers may be missing. */
const documentVersions: readonly unknown[] = [
  1,
  "1.1.0",
  "1.2.0",
  "1.3.0",
  "1.4.0",
  "1.5.0",
  "1.6.0",
  "1.7.0",
  "1.8.0",
  "1.9.0",
];
/** The oldest version that can represent the timeline: 1.1.0 for captions, 1.3.0 for reframing,
 * 1.4.0 for an audio mix, 1.5.0 for font roles, 1.6.0 for a zoom, 1.7.0 for a component with its
 * props, 1.8.0 for B-roll, 1.9.0 for a transition plugin. A newer one holds all that an older one
 * does, so the newest feature decides. */
export function timelineVersion(timeline: Timeline): TimelineDocumentVersion {
  if (pluginCount(timeline.tracks)) return "1.9.0";
  if (timeline.brollV1) return "1.8.0";
  if (timeline.componentsV1.length) return "1.7.0";
  if (zoomCount(timeline.tracks)) return "1.6.0";
  if (timeline.fontRolesV1) return "1.5.0";
  if (timeline.audioMixV1) return "1.4.0";
  if (timeline.tracks.some((t) => t.clips.some((c) => c.effects.some((e) => e.reframe))))
    return "1.3.0";
  return timeline.captionsV1.length ? "1.1.0" : 1;
}
export function newestVersion(
  ...versions: readonly TimelineDocumentVersion[]
): TimelineDocumentVersion {
  return documentVersions[
    Math.max(0, ...versions.map((v) => documentVersions.indexOf(v)))
  ] as TimelineDocumentVersion;
}
/** Rejects an unknown version and content that the declared version cannot represent. */
export function requireVersion(
  declared: unknown,
  needed: TimelineDocumentVersion,
): TimelineDocumentVersion {
  const index = documentVersions.indexOf(declared);
  if (index < 0) throw new DomainError("Unsupported document schema version.");
  if (index < documentVersions.indexOf(needed))
    throw new DomainError(`Document content requires schema ${needed}.`);
  return declared as TimelineDocumentVersion;
}
