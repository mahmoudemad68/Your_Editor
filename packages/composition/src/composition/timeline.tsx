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
  type TimelinePlan,
} from "../application/timeline-mapping.js";
import { pictureLayout, zoomTransform, type ObjectFit } from "../application/picture-layout.js";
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
  if (c.kind === "graphics") {
    const b = p.components.find((b) => b.componentId === c.componentId)!;
    // The contract and factory admit only these compile-time implementations.
    if (b.type === "solid-v1") return <AbsoluteFill style={{ backgroundColor: b.props.color }} />;
    if (b.type === "title-v1")
      return (
        <AbsoluteFill
          style={{
            backgroundColor: b.props.background,
            color: b.props.color,
            ...textStyle(p.textFaces, "titles"),
            fontSize: b.props.fontSize,
            alignItems: "center",
            justifyContent: "center",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          <UnicodeText text={b.props.text} />
        </AbsoluteFill>
      );
    throw new Error("Unknown registered component.");
  }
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
const Visible: React.FC<{ mapped: MappedClip; p: TimelineCompositionProps; hold?: boolean }> = ({
  mapped: m,
  p,
  hold = false,
}) => {
  const f = useCurrentFrame(),
    url = useMediaSource();
  const alpha = !hold && m.fadeInFrames > 0 ? Math.min(1, (f + 1) / m.fadeInFrames) : 1;
  return (
    <AbsoluteFill style={{ opacity: m.opacity * alpha }}>
      {hold ? (
        <Freeze frame={m.durationInFrames - 1}>{content(m, m.durationInFrames - 1, p, url)}</Freeze>
      ) : (
        content(m, f, p, url)
      )}
    </AbsoluteFill>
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
  const url = useMediaSource();
  return (
    <AbsoluteFill style={{ backgroundColor: p.background }}>
      {p.audioMix != null && <Audio src={url(p.audioMix)} />}
      {p.plan.clips.map((m) => (
        <React.Fragment key={m.clip.id}>
          <Sequence from={m.from} durationInFrames={m.durationInFrames} name={m.clip.id}>
            <Visible mapped={m} p={p} />
          </Sequence>
          {m.holdFrames > 0 && (
            <Sequence from={m.from + m.durationInFrames} durationInFrames={m.holdFrames}>
              <Visible mapped={m} p={p} hold />
            </Sequence>
          )}
        </React.Fragment>
      ))}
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
