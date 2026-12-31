import {
  Timeline,
  firstFrameFrom,
  frameTime,
  type TimelineSnapshot,
  type ClipSnapshot,
  type FrameRate,
  projectTimedCaptions,
  type ProjectedCaptionV1,
  type ReframeV1,
  type AudioMixV1,
  type ZoomV1,
  type ComponentInstanceV1,
  type TransitionSound,
  transitionWindow,
} from "@editagent/domain";
import { builtinComponents, type ComponentRegistry } from "@editagent/components";
import type { ComponentBinding, CompositionProxy, RenderInput, TimelineInput } from "./ports.js";
/** `firstFrameFrom` of the domain, as a frame number inside the budget of a render. */
export function firstFrameAt(time: bigint, rate: FrameRate): number {
  const frame = firstFrameFrom(time, rate);
  if (frame > 108000n) throw new Error("Render frame budget exceeded.");
  return Number(frame);
}
export function compositionTiming(input: RenderInput) {
  if (input.compositionId === "FixtureV1")
    return {
      width: input.width,
      height: input.height,
      frameRate: input.frameRate,
      durationInFrames: input.durationInFrames,
    };
  const c = input.props.timeline.composition;
  const rate = {
    numerator: BigInt(c.frameRate.numerator),
    denominator: BigInt(c.frameRate.denominator),
  };
  return {
    width: c.width,
    height: c.height,
    frameRate: { numerator: Number(rate.numerator), denominator: Number(rate.denominator) },
    durationInFrames: firstFrameAt(BigInt(c.durationUs), rate),
  };
}
/** Linear gain of a clip with that of its track. */
export function clipVolume(clip: ClipSnapshot, trackGainDb: number): number {
  const gain = clip.effects
    .filter((e) => e.kind === "gain")
    .reduce((v, e) => v + e.value, clip.volumeDb + trackGainDb);
  return Math.pow(10, Math.min(12, Math.max(-60, gain)) / 20);
}
/**
 * A source frame often starts at a time that microseconds or a decimal fraction cannot hold, such
 * as 2/3 s. A position on the frame's boundary can therefore lie up to about 2 µs before it. The
 * renderer rounds that to the time base of the file and shows the frame; a browser rounds down and
 * shows the one before. This many microseconds put the position inside the frame for both.
 */
const SOURCE_LEAD_US = 20;
/** Every US-128 proxy has this rate. */
const PROXY_FPS = 30;
/**
 * Where a clip starts to read its file, in composition frames, when it draws its frame `frame`.
 * Every host seeks from here. It can lie before the start of the file, but no frame reads there.
 *
 * A proxy puts each frame of the original on the nearest frame of its own 30 fps grid, which can be
 * earlier or later than the original's time: frame 2 of 25 fps is at 0.08 s, and at 0.067 s in the
 * proxy. With the rate of the original, the position is the middle of the proxy frame that holds
 * the source frame of a render. Without it, the proxy can be one frame away.
 */
export function sourceStartFrame(
  { sourceOffsetFrames }: Pick<MappedClip, "sourceOffsetFrames">,
  frame: number,
  { numerator, denominator }: TimelinePlan["timing"]["frameRate"],
  proxy?: CompositionProxy,
): number {
  const start = sourceOffsetFrames + (SOURCE_LEAD_US * numerator) / (denominator * 1000000),
    source = proxy?.sourceFrameRate;
  if (!source) return start;
  const sourceFrame = Math.floor(
      ((start + frame) * denominator * source.numerator) / (numerator * source.denominator),
    ),
    proxyFrame = Math.round((sourceFrame * PROXY_FPS * source.denominator) / source.numerator);
  return ((proxyFrame + 0.5) * numerator) / (denominator * PROXY_FPS) - frame;
}
export interface MappedClip {
  clip: ClipSnapshot;
  from: number;
  durationInFrames: number;
  sourceOffsetFrames: number;
  opacity: number;
  volume: number;
  fadeInFrames: number;
  holdFrames: number;
  layer: number;
  /** Crop path of a reframed clip (US-310); its times are source microseconds. */
  reframe?: ReframeV1;
  /** Zooms of the clip (US-311), one at a time; their times are source microseconds too. */
  zooms?: ZoomV1[];
}
/** A component instance that the registry accepted (US-401), with what its manifest says. */
export interface PlannedComponent extends ComponentInstanceV1 {
  /** Every text that it draws. */
  readonly texts: readonly string[];
  /** The fonts that its manifest asks for. */
  readonly fonts: readonly string[];
}
/** A transition that a component draws (US-403), on the frames of both its clips. */
export interface MappedTransition {
  /** Also the ID of its component in the plan. */
  readonly id: string;
  readonly fromClipId: string;
  readonly toClipId: string;
  /** The first frame, and how many. A window between two frames has none and shows a plain cut. */
  readonly from: number;
  readonly durationInFrames: number;
  /** The cut and the length in microseconds, for the sound. */
  readonly cutUs: string;
  readonly durationUs: string;
  readonly sound: TransitionSound;
}
export interface TimelinePlan {
  /** What the graphics clips and the transitions show, by component or transition ID. */
  components?: PlannedComponent[];
  transitions?: MappedTransition[];
  /** Voice level, music bed and ducking (US-314). Clip volumes include its gains. */
  audioMixV1?: AudioMixV1;
  captionsV1?: ProjectedCaptionV1[];
  clips: MappedClip[];
  timing: ReturnType<typeof compositionTiming>;
}
export type TimelineMappingStage =
  | "canonical_timeline"
  | "timeline_admission"
  | "component_resolution"
  | "clip_mapping"
  | "caption_projection"
  | "caption_budget";
/** Structured internal validation cause, deliberately separate from public job errors. */
export class TimelineMappingError extends Error {
  constructor(
    readonly stage: TimelineMappingStage,
    cause: unknown,
  ) {
    super("Timeline mapping failed.", { cause });
    this.name = "TimelineMappingError";
  }
}
/** The names of render jobs from before US-401. New instances are part of the timeline. The render
 * contract checks these props as it did for those jobs, so a title keeps the characters that
 * `displayText` refuses for a new one. A Windows line break is one line break. A CR alone stays:
 * Chrome draws nothing for it, but it separates Arabic letters. */
const boundInstance = (binding: ComponentBinding): ComponentInstanceV1 => ({
  id: binding.componentId,
  version: "1.0.0",
  ...(binding.type === "solid-v1"
    ? { name: "solid", props: binding.props }
    : {
        name: "title",
        props: { ...binding.props, text: binding.props.text.replaceAll("\r\n", "\n") },
      }),
});
export function mapTimeline(
  input: TimelineInput,
  registry: ComponentRegistry = builtinComponents,
): TimelinePlan {
  let stage: TimelineMappingStage = "canonical_timeline";
  try {
    const snapshot: TimelineSnapshot = Timeline.restore(input.props.timeline).toSnapshot();
    stage = "timeline_admission";
    const c = snapshot.composition,
      rate = {
        numerator: BigInt(c.frameRate.numerator),
        denominator: BigInt(c.frameRate.denominator),
      };
    const timing = compositionTiming(input);
    const fps = timing.frameRate.numerator / timing.frameRate.denominator;
    if (
      fps < 1 ||
      fps > 60 ||
      rate.numerator > 60000n ||
      rate.denominator > 1001n ||
      timing.durationInFrames < 1 ||
      BigInt(c.durationUs) > 1800000000n ||
      c.width % 2 ||
      c.height % 2 ||
      c.width > 4096 ||
      c.height > 4096 ||
      c.width * c.height > 8294400 ||
      snapshot.sources.length > 128 ||
      snapshot.tracks.length > 64 ||
      snapshot.sources.some((s) => BigInt(s.durationUs) > 1800000000n)
    )
      throw new Error("Timeline render admission exceeded.");
    stage = "component_resolution";
    const placed = snapshot.componentsV1 ?? [],
      joined = snapshot.tracks.flatMap(({ transitions }) =>
        transitions.flatMap((t) => (t.kind === "component" ? [{ ...t.component, id: t.id }] : [])),
      ),
      instances = [...input.props.components.map(boundInstance), ...placed, ...joined];
    const componentIds = new Set(instances.map((instance) => instance.id));
    if (componentIds.size !== instances.length) throw new Error("Duplicate component binding.");
    // The last check before a render. Its error names the prop that the component refuses.
    for (const instance of [...placed, ...joined]) registry.require(instance, instance.props);
    const joins = new Set(joined.map(({ id }) => id));
    // A transition needs the pictures of two clips, and nothing else draws them.
    for (const instance of instances)
      if ((registry.find(instance)!.category === "transition") !== joins.has(instance.id))
        throw new Error("A transition is only for the join of two clips.");
    const clips: MappedClip[] = [],
      transitions: MappedTransition[] = [],
      mix = snapshot.audioMixV1;
    stage = "clip_mapping";
    snapshot.tracks.forEach((track, layer) => {
      const trackGain =
        (track.id === mix?.music?.trackId ? mix.music.gainDb : mix?.voiceGainDb) ?? 0;
      for (const clip of track.clips) {
        if (clip.text !== null && clip.text.length > 1000)
          throw new Error("Caption render budget exceeded.");
        if (
          clip.kind === "graphics" &&
          (!clip.componentId || !componentIds.has(clip.componentId) || joins.has(clip.componentId))
        )
          throw new Error("Unknown graphics component.");
        const start = BigInt(clip.timelineStartUs),
          end = start + BigInt(clip.outPoint) - BigInt(clip.inPoint);
        const from = firstFrameAt(start, rate),
          until = firstFrameAt(end, rate);
        if (until <= from) throw new Error("Clip has no visible composition frame.");
        const sourceOffsetUs = BigInt(clip.inPoint) + frameTime(BigInt(from), rate) - start;
        const opacity = clip.effects
          .filter((e) => e.kind === "opacity")
          .reduce((v, e) => v * e.value, clip.opacity);
        const reframe = clip.effects.find((e) => e.kind === "reframe")?.value;
        const zooms = clip.effects.flatMap((e) => (e.kind === "zoom" ? [e.value] : []));
        const incoming = track.transitions.find(
          (t) => t.toClipId === clip.id && t.kind === "dissolve",
        );
        const outgoing = track.transitions.find(
          (t) => t.fromClipId === clip.id && t.kind === "dissolve",
        );
        const plugin = track.transitions.find((t) => t.fromClipId === clip.id);
        if (plugin?.kind === "component") {
          const window = transitionWindow(end, BigInt(plugin.durationUs)),
            first = firstFrameAt(window.startUs, rate);
          transitions.push({
            id: plugin.id,
            fromClipId: clip.id,
            toClipId: plugin.toClipId,
            from: first,
            durationInFrames: firstFrameAt(window.endUs, rate) - first,
            cutUs: String(end),
            durationUs: plugin.durationUs,
            sound: plugin.sound,
          });
        }
        const transitionFrames = (us: string) =>
          Math.max(1, firstFrameAt(end + BigInt(us), rate) - until);
        const fadeInFrames = incoming
          ? Math.max(1, firstFrameAt(start + BigInt(incoming.durationUs), rate) - from)
          : 0;
        const holdFrames = outgoing ? transitionFrames(outgoing.durationUs) : 0;
        clips.push({
          clip,
          from,
          durationInFrames: until - from,
          sourceOffsetFrames: (Number(sourceOffsetUs) * fps) / 1000000,
          opacity,
          volume: clipVolume(clip, trackGain),
          fadeInFrames,
          holdFrames,
          layer,
          ...(reframe ? { reframe } : {}),
          ...(zooms.length ? { zooms } : {}),
        });
      }
    });
    if (clips.length > 2048) throw new Error("Timeline clip budget exceeded.");
    stage = "caption_projection";
    const captionsV1 = projectTimedCaptions(snapshot);
    stage = "caption_budget";
    if (
      clips.length + captionsV1.length > 2048 ||
      captionFrameBoundaries({ clips, timing, captionsV1 }).length > 4096
    )
      throw new Error("Caption frame budget exceeded.");
    const shown = new Set([...clips.map(({ clip }) => clip.componentId), ...joins]);
    const components: PlannedComponent[] = instances
      .filter((instance) => shown.has(instance.id))
      .map((instance) => ({
        ...instance,
        texts: registry.texts(instance, instance.props),
        fonts: registry.find(instance)!.requiredFonts,
      }));
    return {
      clips,
      timing,
      ...(components.length ? { components } : {}),
      ...(transitions.length ? { transitions } : {}),
      ...(captionsV1.length ? { captionsV1 } : {}),
      ...(mix ? { audioMixV1: mix } : {}),
    };
  } catch (cause) {
    throw new TimelineMappingError(stage, cause);
  }
}
export function captionFrameBoundaries(plan: TimelinePlan): number[] {
  const rate = {
    numerator: BigInt(plan.timing.frameRate.numerator),
    denominator: BigInt(plan.timing.frameRate.denominator),
  };
  return [
    ...new Set(
      (plan.captionsV1 ?? [])
        .flatMap((c) => [
          c.startUs,
          c.endUs,
          ...c.lines.flat().flatMap((w) => [w.startUs, w.endUs]),
        ])
        .map((t) => firstFrameAt(BigInt(t), rate))
        .filter((n) => n > 0 && n < plan.timing.durationInFrames),
    ),
  ].sort((a, b) => a - b);
}
