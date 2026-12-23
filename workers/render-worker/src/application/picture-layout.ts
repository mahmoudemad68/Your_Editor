import {
  frameTime,
  reframeAt,
  reframeWindow,
  type FrameRate,
  type ReframeV1,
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

/** How one frame of a reframed clip fills the composition. `frame` counts from the clip start. */
export function pictureLayout(
  reframe: ReframeV1,
  { clip, from }: Pick<MappedClip, "clip" | "from">,
  frame: number,
  rate: Record<keyof FrameRate, number>,
): PictureLayout {
  // The integer clock of the absolute composition frame, moved to source time as mapTimeline does.
  const at = frameTime(BigInt(from + frame), {
      numerator: BigInt(rate.numerator),
      denominator: BigInt(rate.denominator),
    }),
    timeUs = Number(BigInt(clip.inPoint) + at - BigInt(clip.timelineStartUs)),
    { layout, x, y } = reframeAt(reframe, timeUs);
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
