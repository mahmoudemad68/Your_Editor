import React from "react";
import { UnicodeText } from "./unicode-text.js";
import { WordCaption } from "./word-captions.js";
import { useMediaSource, type MediaSource } from "./media-source.js";
import {
  AbsoluteFill,
  Sequence,
  OffthreadVideo,
  Audio,
  Img,
  Freeze,
  useCurrentFrame,
} from "remotion";
import type { ComponentBinding, CompositionAsset, TimelineInput } from "../application/ports.js";
import type { MappedClip, TimelinePlan } from "../application/timeline-mapping.js";
export interface TimelineCompositionProps extends Record<string, unknown> {
  /** Pixel size of the encoded file; `plan.timing` holds the composition size. */
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  plan: TimelinePlan;
  assets: CompositionAsset[];
  components: ComponentBinding[];
  captionStyle: TimelineInput["props"]["captionStyle"];
  background: string;
}
function content(m: MappedClip, p: TimelineCompositionProps, url: MediaSource, hold = false) {
  const c = m.clip;
  if (c.kind === "caption")
    return (
      <AbsoluteFill
        style={{
          justifyContent: "flex-end",
          alignItems: "center",
          padding: 16,
          fontFamily: '"DejaVu Sans", "Noto Color Emoji", sans-serif',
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
            fontFamily: '"DejaVu Sans", "Noto Color Emoji", sans-serif',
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
  const a = p.assets.find((a) => a.sourceId === c.sourceId);
  if (!a) throw new Error("Missing verified source.");
  const src = url(a.name);
  if (c.kind === "audio")
    return hold ? null : <Audio src={src} trimBefore={m.sourceOffsetFrames} volume={m.volume} />;
  if (a.kind === "image")
    return <Img src={src} style={{ width: "100%", height: "100%", objectFit: "contain" }} />;
  const video = (
    <OffthreadVideo
      src={a.proxy ? url(a.proxy.name) : src}
      trimBefore={m.sourceOffsetFrames}
      muted={hold || a.proxy !== undefined}
      volume={m.volume}
      style={{ width: "100%", height: "100%", objectFit: "contain" }}
    />
  );
  // A preview proxy has no sound; the original's audio keeps preview and final aligned.
  return a.proxy && a.audioPresent && !hold ? (
    <>
      {video}
      <Audio src={src} trimBefore={m.sourceOffsetFrames} volume={m.volume} />
    </>
  ) : (
    video
  );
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
        <Freeze frame={m.durationInFrames - 1}>{content(m, p, url, true)}</Freeze>
      ) : (
        content(m, p, url)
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
  <AbsoluteFill style={{ backgroundColor: p.background }}>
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
