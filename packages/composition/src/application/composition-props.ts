import { editorPresentation, type TimelineSnapshot } from "@editagent/domain";
import type { CompositionAsset, TimelineInput } from "./ports.js";
import { mapTimeline } from "./timeline-mapping.js";
import type { TimelineCompositionProps } from "../composition/timeline.js";

/** The only builder of `TimelineV1` props: the render worker and the in-browser preview use it. */
export function timelineCompositionProps(
  input: TimelineInput,
  assets: CompositionAsset[],
  output?: { readonly width: number; readonly height: number },
): TimelineCompositionProps {
  const plan = mapTimeline(input),
    { timing } = plan;
  return {
    ...input.props,
    plan,
    assets,
    width: output?.width ?? timing.width,
    height: output?.height ?? timing.height,
    fps: timing.frameRate.numerator / timing.frameRate.denominator,
    durationInFrames: timing.durationInFrames,
  };
}

/** Sources whose picture the preview must load: images, and the proxy of each video. */
export function previewSources(timeline: TimelineSnapshot): string[] {
  const used = new Set(
    timeline.tracks.flatMap((track) =>
      track.clips.flatMap((clip) =>
        clip.sourceId !== null && clip.kind !== "audio" ? [clip.sourceId] : [],
      ),
    ),
  );
  return timeline.sources.filter((source) => used.has(source.id)).map((source) => source.id);
}

/**
 * Props of the in-browser preview (US-418): the picture of a render of the same saved timeline.
 * It is silent, because the only media a browser may load is the US-128 picture proxy. Each asset
 * is named by its source id; `MediaSourceProvider` maps that name to a signed URL.
 */
export function previewCompositionProps(timeline: TimelineSnapshot): TimelineCompositionProps {
  const props = timelineCompositionProps(
    {
      schemaVersion: 1,
      renderVersion: "",
      compositionId: "TimelineV1",
      correlationId: "",
      props: { timeline, ...editorPresentation() },
    },
    timeline.sources.map(({ id, kind }) => ({
      sourceId: id,
      kind,
      name: id,
      audioPresent: false,
      ...(kind === "video" ? { proxy: { name: id } } : {}),
    })),
  );
  return {
    ...props,
    plan: { ...props.plan, clips: props.plan.clips.filter((m) => m.clip.kind !== "audio") },
  };
}
