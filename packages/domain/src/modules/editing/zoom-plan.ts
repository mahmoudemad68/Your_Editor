/** Plans the window of one zoom (US-311). Deterministic, no video access.
 *
 * The window stays in one place for the whole zoom. It holds everything that the subject covers of
 * the visible frame during the zoom, so a subject that moves makes the zoom weaker instead of
 * leaving the frame, and a noisy track cannot shake the picture. Every window on the way to it
 * contains it, so the subject is inside during the moves as well. */
import { DomainError } from "../../kernel/error.js";
import { reframeAt, reframeWindow, type ReframeV1 } from "./reframe.js";
import { MIN_SUBJECT_CONFIDENCE, type SubjectTrackV1 } from "./subject-track.js";
import { lastAt } from "./sorted.js";
import { MAX_ZOOM_WINDOW, ZOOM_UNIT, restoreZoom, zoomWindowSize, type ZoomV1 } from "./zoom.js";

/** Space kept around the subject, as a part of the frame, where the frame has that much. */
export const ZOOM_MARGIN = 0.02;

/** Edges as parts of the visible frame. Below 0 or above 1 is outside it. */
export interface FrameBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export interface ZoomPlanInput extends Pick<
  ZoomV1,
  "startUs" | "endUs" | "easeInUs" | "easeOutUs" | "easing" | "intensity"
> {
  /** Already parsed by parseSubjectTrack; null when there is none. */
  readonly track: SubjectTrackV1 | null;
  /** The crop path of the clip, if it has one. */
  readonly reframe: ReframeV1 | null;
  readonly composition: { readonly width: number; readonly height: number };
  /** Fixed anchor in parts of the frame; null for the subject, or the frame center without one. */
  readonly point: { readonly x: number; readonly y: number } | null;
}
/** Where the whole source picture lies in the frame. The renderer lays the clip out the same way. */
export function pictureBox(
  reframe: ReframeV1 | null,
  source: { readonly width: number; readonly height: number },
  composition: { readonly width: number; readonly height: number },
  timeUs: number,
): FrameBox {
  const { layout, x, y } = reframe
    ? reframeAt(reframe, timeUs)
    : ({ layout: "blur", x: 0, y: 0 } as const);
  if (layout === "track" && reframe?.source) {
    const { width, height } = reframe.source,
      window = reframeWindow(reframe.source, reframe.aspect);
    return {
      left: -x / window.width,
      top: -y / window.height,
      right: (width - x) / window.width,
      bottom: (height - y) / window.height,
    };
  }
  // A center crop covers the frame. A blurred or plain clip is contained in it.
  const across = composition.width / source.width,
    down = composition.height / source.height,
    scale = layout === "blur" ? Math.min(across, down) : Math.max(across, down),
    width = (source.width * scale) / composition.width,
    height = (source.height * scale) / composition.height;
  return {
    left: (1 - width) / 2,
    top: (1 - height) / 2,
    right: (1 + width) / 2,
    bottom: (1 + height) / 2,
  };
}
const atUs = (k: { readonly atUs: string }) => k.atUs;
/** Everything the subject covers of the frame between two source times, or null when it is not
 * visible. Boxes and crop paths move linearly between their keyframes, so the extremes are at the
 * keyframes and no time in between has to be sampled. */
export function subjectRegion(
  input: Pick<ZoomPlanInput, "track" | "reframe" | "composition">,
  startUs: number,
  endUs: number,
): FrameBox | null {
  const { track, reframe, composition } = input;
  if (!track) return null;
  const edges = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const segment of track.segments) {
    const from = Math.max(startUs, Number(segment.startUs)),
      to = Math.min(endUs, Number(segment.endUs)),
      boxes = segment.observations.filter((o) => o.confidence >= MIN_SUBJECT_CONFIDENCE);
    if (from >= to || boxes.length === 0) continue;
    const boxAt = (time: number) => {
      const index = lastAt(boxes, time, atUs),
        a = boxes[index]!,
        b = boxes[index + 1],
        at = Number(a.atUs),
        share = !b || time <= at ? 0 : (time - at) / (Number(b.atUs) - at),
        mix = (key: "x" | "y" | "width" | "height") =>
          share === 0 ? a[key] : a[key] + (b![key] - a[key]) * share,
        [x, y] = [mix("x"), mix("y")];
      return {
        left: x / track.width,
        top: y / track.height,
        right: (x + mix("width")) / track.width,
        bottom: (y + mix("height")) / track.height,
      };
    };
    // One layout at a time: at a change, both the old and the new one count.
    for (const part of reframe?.segments ?? [null]) {
      const start = part ? Math.max(from, Number(part.startUs)) : from,
        end = part ? Math.min(to, Number(part.endUs)) : to;
      if (start >= end) continue;
      const path = part && { ...reframe!, segments: [part] },
        // Long tracks and paths have many keyframes, so read only the ones of this part.
        near = boxes.slice(lastAt(boxes, start, atUs), lastAt(boxes, end, atUs) + 1),
        times = [...near, ...(part?.keyframes ?? [])]
          .map((k) => Number(k.atUs))
          .filter((at) => at > start && at < end);
      for (const time of [start, ...times, end]) {
        const box = boxAt(time),
          picture = pictureBox(path, track, composition, time),
          width = picture.right - picture.left,
          height = picture.bottom - picture.top;
        edges.left = Math.min(edges.left, picture.left + box.left * width);
        edges.right = Math.max(edges.right, picture.left + box.right * width);
        edges.top = Math.min(edges.top, picture.top + box.top * height);
        edges.bottom = Math.max(edges.bottom, picture.top + box.bottom * height);
      }
    }
  }
  // Also the case without any box: a crop path can leave the subject outside the frame.
  return edges.left < 1 && edges.right > 0 && edges.top < 1 && edges.bottom > 0 ? edges : null;
}
export function planZoom(input: ZoomPlanInput): ZoomV1 {
  const { startUs, endUs, easeInUs, easeOutUs, easing, intensity, point } = input,
    region = subjectRegion(input, Number(startUs), Number(endUs)),
    inside = (v: number) => Math.min(1, Math.max(0, v)),
    // What the window has to hold on one axis, rounded outwards.
    keep = (low: number, high: number) =>
      [
        Math.floor(inside(low - ZOOM_MARGIN) * ZOOM_UNIT),
        Math.ceil(inside(high + ZOOM_MARGIN) * ZOOM_UNIT),
      ] as const,
    across = region && keep(region.left, region.right),
    down = region && keep(region.top, region.bottom),
    size = Math.max(zoomWindowSize(intensity), ...[across, down].map((k) => (k ? k[1] - k[0] : 0)));
  if (size > MAX_ZOOM_WINDOW)
    throw new DomainError("The subject needs the whole frame, so there is no room for a zoom.");
  const place = (anchor: number, held: readonly [number, number] | null) => {
    // The anchor keeps its place on screen, unless the subject or the frame edge needs another.
    const start = Math.round(inside(anchor) * (ZOOM_UNIT - size));
    return held ? Math.min(held[0], Math.max(held[1] - size, start)) : start;
  };
  const middle = (low: number, high: number) => (inside(low) + inside(high)) / 2;
  return restoreZoom({
    schemaVersion: "1.0.0",
    startUs,
    endUs,
    easeInUs,
    easeOutUs,
    easing,
    intensity,
    window: {
      x: place(point?.x ?? (region ? middle(region.left, region.right) : 0.5), across),
      y: place(point?.y ?? (region ? middle(region.top, region.bottom) : 0.5), down),
      size,
    },
  });
}
