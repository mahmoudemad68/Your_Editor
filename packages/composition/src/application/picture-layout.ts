import {
  frameTime,
  reframeAt,
  reframeWindow,
  type FrameRate,
  zoomAt,
  type ReframeV1,
  type ZoomV1,
} from "@editagent/domain";
import type { MappedClip } from "./timeline-mapping.js";

export type ObjectFit = "contain" | "cover" | "fill";
export interface PictureLayout {
  /** Position and size of the picture as CSS percentages of the composition. */
  readonly box: { left: string; top: string; width: string; height: string };
  readonly objectFit: ObjectFit;
  /** Show a blurred, frame-filling copy behind the picture. */
  readonly backdrop: boolean;
}
const full = { left: "0%", top: "0%", width: "100%", height: "100%" };

/** Source time of one frame of a clip: the integer clock of the absolute composition frame, moved to
 * source time as mapTimeline does. `frame` counts from the clip start. */
function sourceTime(
  { clip, from }: Pick<MappedClip, "clip" | "from">,
  frame: number,
  rate: Record<keyof FrameRate, number>,
): number {
  const at = frameTime(BigInt(from + frame), {
    numerator: BigInt(rate.numerator),
    denominator: BigInt(rate.denominator),
  });
  return Number(BigInt(clip.inPoint) + at - BigInt(clip.timelineStartUs));
}
/** CSS transform, from the top left corner, that magnifies the finished picture of a clip for one
 * frame of a zoom (US-311). It applies to the frame that a crop path already filled. */
export function zoomTransform(
  zooms: readonly ZoomV1[],
  mapped: Pick<MappedClip, "clip" | "from">,
  frame: number,
  rate: Record<keyof FrameRate, number>,
): string {
  const timeUs = sourceTime(mapped, frame, rate);
  for (const zoom of zooms) {
    const view = zoomAt(zoom, timeUs);
    if (!view) continue;
    const { scale, x, y } = view;
    return `translate(${-x * scale * 100}%, ${-y * scale * 100}%) scale(${scale})`;
  }
  return "none";
}
/** How one frame of a reframed clip fills the composition. `frame` counts from the clip start. */
export function pictureLayout(
  reframe: ReframeV1,
  mapped: Pick<MappedClip, "clip" | "from">,
  frame: number,
  rate: Record<keyof FrameRate, number>,
): PictureLayout {
  const { layout, x, y } = reframeAt(reframe, sourceTime(mapped, frame, rate));
  if (layout === "blur") return { box: full, objectFit: "contain", backdrop: true };
  const source = reframe.source;
  // A center crop needs no source size, so it also works for sources without a subject track.
  if (layout === "center" || !source) return { box: full, objectFit: "cover", backdrop: false };
  const window = reframeWindow(source, reframe.aspect),
    percent = (value: number, of: number) => `${(value * 100) / of}%`;
  return {
    box: {
      left: percent(-x, window.width),
      top: percent(-y, window.height),
      width: percent(source.width, window.width),
      height: percent(source.height, window.height),
    },
    // The box already has the shape of the source.
    objectFit: "fill",
    backdrop: false,
  };
}
