import React from "react";
import { UnicodeText } from "./unicode-text.js";
import { WordCaption } from "./word-captions.js";
import { useMediaSource, type MediaSource } from "./media-source.js";
import { textStyle, WithTextFaces } from "./text-faces.js";
import {
  AbsoluteFill,
  Sequence,
  OffthreadVideo,
  Audio,
  Img,
  Freeze,
  useCurrentFrame,
} from "remotion";
import type {
  ComponentBinding,
  CompositionAsset,
  TextFaces,
  TimelineInput,
} from "../application/ports.js";
import {
  sourceStartFrame,
  type MappedClip,
  type MappedTransition,
  type TimelinePlan,
} from "../application/timeline-mapping.js";
import { pictureLayout, zoomTransform, type ObjectFit } from "../application/picture-layout.js";
import { componentKey } from "@editagent/components";
import { builtinComponentFactory } from "@editagent/components/react";
import type { ReframeV1, ZoomV1 } from "@editagent/domain";
export interface TimelineCompositionProps extends Record<string, unknown> {
  /** Pixel size of the encoded file; `plan.timing` holds the composition size. */
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  plan: TimelinePlan;
  assets: CompositionAsset[];
  /** Name of the finished soundtrack of all clips, or null without sound. Required, so no typed
   * caller forgets it; untyped input props that miss it are drawn without sound. */
  audioMix: string | null;
  /** Checked font files of the captions and titles (US-407). Null draws with the installed font. */
  textFaces: TextFaces | null;
  components: ComponentBinding[];
  captionStyle: TimelineInput["props"]["captionStyle"];
  background: string;
}
type Media = (objectFit: ObjectFit) => React.ReactElement;
/** One frame of a reframed clip (US-310). The picture element keeps its place in the tree while
 * the layout changes, so its sound is never split or doubled. */
const Reframed: React.FC<{
  path: ReframeV1;
  mapped: MappedClip;
  timing: TimelinePlan["timing"];
  media: Media;
}> = ({ path, mapped, timing, media }) => {
  const layout = pictureLayout(path, mapped, useCurrentFrame(), timing.frameRate),
    radius = Math.round(Math.min(timing.width, timing.height) / 30);
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {layout.backdrop && (
        <AbsoluteFill
          key="backdrop"
          // Larger than the frame, because a blur fades out towards the edge of its element.
          style={{ filter: `blur(${radius}px) brightness(0.6)`, transform: "scale(1.2)" }}
        >
          {media("cover")}
        </AbsoluteFill>
      )}
      <div key="picture" style={{ position: "absolute", ...layout.box }}>
        {media(layout.objectFit)}
      </div>
    </AbsoluteFill>
  );
};
/** One frame of a zoomed clip (US-311). It wraps the finished picture, so it works the same on a
 * plain and a reframed clip, and in every output size. */
const Zoomed: React.FC<{
  zooms: readonly ZoomV1[];
  mapped: MappedClip;
  timing: TimelinePlan["timing"];
  children: React.ReactNode;
}> = ({ zooms, mapped, timing, children }) => (
  <AbsoluteFill style={{ overflow: "hidden" }}>
    <AbsoluteFill
      style={{
        transform: zoomTransform(zooms, mapped, useCurrentFrame(), timing.frameRate),
        transformOrigin: "0 0",
      }}
    >
      {children}
    </AbsoluteFill>
  </AbsoluteFill>
);
/** What a graphics clip or a transition shows. A transition also gets the pictures of its clips. */
function component(
  id: string | null,
  frame: number,
  durationInFrames: number,
  p: TimelineCompositionProps,
  pictures: { readonly from?: React.ReactNode; readonly to?: React.ReactNode } = {},
) {
  const instance = p.plan.components?.find((item) => item.id === id);
  if (!instance) throw new Error("Unknown registered component.");
  const { width, height, frameRate } = p.plan.timing,
    key = componentKey(instance);
  // The props were checked before: by the registry, or by the render contract for an old binding.
  return builtinComponentFactory.create(instance, {
    frame,
    durationInFrames,
    frameRate,
    width,
    height,
    Text: UnicodeText,
    textStyle: textStyle(p.textFaces, p.textFaces?.components?.[key] ? key : "titles"),
    ...pictures,
  });
}
function content(m: MappedClip, frame: number, p: TimelineCompositionProps, url: MediaSource) {
  const c = m.clip;
  if (c.kind === "caption")
    return (
      <AbsoluteFill
        style={{
          justifyContent: "flex-end",
          alignItems: "center",
          padding: 16,
          ...textStyle(p.textFaces, "captions"),
          fontSize: p.captionStyle.fontSize,
          color: p.captionStyle.color,
        }}
      >
        <div
          dir={p.captionStyle.direction}
          style={{
            backgroundColor: p.captionStyle.background,
            padding: 8,
            whiteSpace: "pre-wrap",
            maxWidth: "100%",
            overflowWrap: "anywhere",
          }}
        >
          <UnicodeText text={c.text!} />
        </div>
      </AbsoluteFill>
    );
  if (c.kind === "graphics") return component(c.componentId, frame, m.durationInFrames, p);
  // All sound comes from the mix, which ramps every join. Clips only bring pictures.
  if (c.kind === "audio") return null;
  const a = p.assets.find((a) => a.sourceId === c.sourceId);
  if (!a) throw new Error("Missing verified source.");
  const src = url(a.name);
  const picture = (media: Media) => {
    const framed = m.reframe ? (
      <Reframed path={m.reframe} mapped={m} timing={p.plan.timing} media={media} />
    ) : (
      media("contain")
    );
    return m.zooms ? (
      <Zoomed zooms={m.zooms} mapped={m} timing={p.plan.timing}>
        {framed}
      </Zoomed>
    ) : (
      framed
    );
  };
  if (a.kind === "image")
    return picture((objectFit) => (
      // Every host names the whole picture, and nothing describes one still in it.
      <Img src={src} alt="" style={{ width: "100%", height: "100%", objectFit }} />
    ));
  return picture((objectFit) => (
    // What `trimBefore` does, but that refuses a start before the file.
    <Sequence layout="none" from={-sourceStartFrame(m, frame, p.plan.timing.frameRate, a.proxy)}>
      <OffthreadVideo
        src={a.proxy ? url(a.proxy.name) : src}
        muted
        style={{ width: "100%", height: "100%", objectFit }}
      />
    </Sequence>
  ));
}
const Visible: React.FC<{
  mapped: MappedClip;
  p: TimelineCompositionProps;
  /** Stands still on this frame, without the fade of its dissolve. */
  hold?: number;
}> = ({ mapped: m, p, hold }) => {
  const f = useCurrentFrame(),
    url = useMediaSource();
  const alpha =
    hold === undefined && m.fadeInFrames > 0 ? Math.min(1, (f + 1) / m.fadeInFrames) : 1;
  return (
    <AbsoluteFill style={{ opacity: m.opacity * alpha }}>
      {hold === undefined ? (
        content(m, f, p, url)
      ) : (
        <Freeze frame={hold}>{content(m, hold, p, url)}</Freeze>
      )}
    </AbsoluteFill>
  );
};
/** One clip in a transition. It plays as long as it lasts. On the other side of the cut its last or
 * first frame stands still, because the sound and the picture outside a clip were cut away. */
const Side: React.FC<{
  mapped: MappedClip;
  transition: MappedTransition;
  p: TimelineCompositionProps;
}> = ({ mapped, transition, p }) => {
  const frame = useCurrentFrame() + transition.from - mapped.from,
    last = mapped.durationInFrames - 1;
  if (frame < 0 || frame > last)
    return <Visible mapped={mapped} p={p} hold={frame < 0 ? 0 : last} />;
  return (
    <Sequence layout="none" from={mapped.from - transition.from}>
      <Visible mapped={mapped} p={p} />
    </Sequence>
  );
};
const Transition: React.FC<{ transition: MappedTransition; p: TimelineCompositionProps }> = ({
  transition,
  p,
}) => {
  const side = (id: string) => (
    <Side mapped={p.plan.clips.find(({ clip }) => clip.id === id)!} transition={transition} p={p} />
  );
  return component(transition.id, useCurrentFrame(), transition.durationInFrames, p, {
    from: side(transition.fromClipId),
    to: side(transition.toClipId),
  });
};
/** A clip where no transition draws it. */
const Alone: React.FC<{
  mapped: MappedClip;
  before: MappedTransition | undefined;
  after: MappedTransition | undefined;
  p: TimelineCompositionProps;
}> = ({ mapped: m, before, after, p }) => {
  const from = before ? before.from + before.durationInFrames : m.from,
    durationInFrames = (after?.from ?? m.from + m.durationInFrames) - from,
    picture = <Visible mapped={m} p={p} />;
  // Two transitions can meet in the middle of a clip that lasts a few frames.
  if (durationInFrames < 1) return null;
  return (
    <Sequence from={from} durationInFrames={durationInFrames} name={m.clip.id}>
      {before ? (
        // The clip goes on where the transition left it.
        <Sequence layout="none" from={m.from - from}>
          {picture}
        </Sequence>
      ) : (
        picture
      )}
    </Sequence>
  );
};
/**
 * Lays the timeline out in composition pixels and scales the whole picture to the output size, so
 * text, margins and media keep their proportions in every profile.
 */
export const TimelineComposition: React.FC<TimelineCompositionProps> = (p) => {
  const { width, height } = p.plan.timing;
  if (width === p.width && height === p.height) return <Layers {...p} />;
  return (
    <AbsoluteFill
      style={{
        width,
        height,
        transform: `scale(${p.width / width}, ${p.height / height})`,
        transformOrigin: "0 0",
      }}
    >
      <Layers {...p} />
    </AbsoluteFill>
  );
};
const Layers: React.FC<TimelineCompositionProps> = (p) => (
  // The preview can get other faces while it is mounted. They never change in a render.
  <WithTextFaces key={JSON.stringify(p.textFaces)} faces={p.textFaces}>
    <Picture {...p} />
  </WithTextFaces>
);
const Picture: React.FC<TimelineCompositionProps> = (p) => {
  const url = useMediaSource(),
    transitions = (p.plan.transitions ?? []).filter((t) => t.durationInFrames > 0);
  return (
    <AbsoluteFill style={{ backgroundColor: p.background }}>
      {p.audioMix != null && <Audio src={url(p.audioMix)} />}
      {p.plan.clips.map((m) => {
        const before = transitions.find((t) => t.toClipId === m.clip.id),
          after = transitions.find((t) => t.fromClipId === m.clip.id);
        return (
          <React.Fragment key={m.clip.id}>
            <Alone mapped={m} before={before} after={after} p={p} />
            {m.holdFrames > 0 && (
              <Sequence from={m.from + m.durationInFrames} durationInFrames={m.holdFrames}>
                <Visible mapped={m} p={p} hold={m.durationInFrames - 1} />
              </Sequence>
            )}
            {after && (
              <Sequence
                from={after.from}
                durationInFrames={after.durationInFrames}
                name={`transition ${after.id}`}
              >
                <Transition transition={after} p={p} />
              </Sequence>
            )}
          </React.Fragment>
        );
      })}
      {p.plan.captionsV1?.map((caption, i) => (
        <WordCaption
          key={`${caption.captionId}-${caption.sourceClipId}-${i}`}
          schemaVersion="1.0.0"
          caption={caption}
          textFaces={p.textFaces}
          width={p.plan.timing.width}
          height={p.plan.timing.height}
          frameRate={{
            numerator: String(p.plan.timing.frameRate.numerator),
            denominator: String(p.plan.timing.frameRate.denominator),
          }}
        />
      ))}
    </AbsoluteFill>
  );
};
