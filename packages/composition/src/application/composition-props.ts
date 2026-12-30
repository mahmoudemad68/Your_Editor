import { editorPresentation, type TimelineSnapshot } from "@editagent/domain";
import type { CompositionAsset, TimelineInput } from "./ports.js";
import { previewTextFaces, type PreviewFont } from "./preview-text-faces.js";
import { chosenFontIds } from "./render-text.js";
import { mapTimeline, type TimelinePlan } from "./timeline-mapping.js";
import type { TimelineCompositionProps } from "../composition/timeline.js";

/** The only builder of `TimelineV1` props: the render worker and the in-browser preview use it. */
export function timelineCompositionProps(
  input: TimelineInput,
  plan: TimelinePlan,
  files: {
    readonly assets: CompositionAsset[];
    readonly audioMix: string | null;
    readonly textFaces: TimelineCompositionProps["textFaces"];
  },
  output: { readonly width: number; readonly height: number } = plan.timing,
): TimelineCompositionProps {
  const { frameRate, durationInFrames } = plan.timing;
  return {
    ...input.props,
    plan,
    ...files,
    width: output.width,
    height: output.height,
    fps: frameRate.numerator / frameRate.denominator,
    durationInFrames,
  };
}

/** Sources whose picture the preview must load: images, and the proxy of each video. */
export function previewSources(
  timeline: TimelineSnapshot,
): Pick<TimelineSnapshot["sources"][number], "id" | "kind">[] {
  const used = new Set(
    timeline.tracks.flatMap((track) =>
      track.clips.flatMap((clip) =>
        clip.sourceId !== null && clip.kind !== "audio" ? [clip.sourceId] : [],
      ),
    ),
  );
  return timeline.sources
    .filter((source) => used.has(source.id))
    .map(({ id, kind }) => ({ id, kind }));
}

/** The render input that the editor's own render Job would have, without its identity. */
const previewInput = (timeline: TimelineSnapshot): TimelineInput => ({
  schemaVersion: 1,
  renderVersion: "",
  compositionId: "TimelineV1",
  correlationId: "",
  props: { timeline, ...editorPresentation() },
});

/** Registry fonts chosen for text that the preview draws. Without any it needs no font list. */
export const previewFontIds = (timeline: TimelineSnapshot): string[] =>
  chosenFontIds(previewInput(timeline));

/**
 * Props of the in-browser preview (US-418): the picture of a render of the same saved timeline.
 * It is silent, because a browser may load only still pictures and US-128 picture proxies. Assets are
 * named by source id and text faces by font id; `MediaSourceProvider` maps both to signed URLs.
 */
export function previewCompositionProps(
  timeline: TimelineSnapshot,
  fonts: readonly PreviewFont[] = [],
): TimelineCompositionProps {
  const input = previewInput(timeline),
    plan = mapTimeline(input);
  return timelineCompositionProps(input, plan, {
    assets: timeline.sources.map(({ id, kind }) => ({
      sourceId: id,
      kind,
      name: id,
      ...(kind === "video" ? { proxy: { name: id } } : {}),
    })),
    audioMix: null,
    textFaces: previewTextFaces(input, plan, fonts),
  });
}
