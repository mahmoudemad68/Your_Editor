/** Zoom of one clip as effect parameters (US-311). Pure data, no video access. Times are source
 * microseconds, the clock of inPoint and outPoint, so moving, trimming and splitting a clip never
 * rewrites a zoom. Positions are parts of the visible frame, after a crop path has been applied. */
import { DomainError } from "../../kernel/error.js";
import { microseconds } from "../../kernel/time.js";
import { numeric, object } from "./validation.js";

export const ZOOM_EASINGS = Object.freeze([
  "linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
] as const);
export type ZoomEasing = (typeof ZOOM_EASINGS)[number];
/** Positions and sizes are whole numbers of these parts of the frame, so bounds are exact. */
export const ZOOM_UNIT = 1_000_000;
/** Less than this is not visible as a zoom. */
export const MIN_ZOOM_INTENSITY = 1.01;
export const MAX_ZOOM_INTENSITY = 3;
export const MIN_ZOOM_US = 100_000;
/** Keeps a snapshot far below the 1 MiB contract limits. */
export const MAX_TIMELINE_ZOOMS = 500;

export interface ZoomV1 {
  schemaVersion: "1.0.0";
  /** Half-open source range. The frame is unchanged outside it. */
  startUs: string;
  endUs: string;
  /** Length of the move in from the start, and of the move back up to the end. 0 is a cut. */
  easeInUs: string;
  easeOutUs: string;
  easing: ZoomEasing;
  /** Requested magnification at the peak. The planned one is ZOOM_UNIT / window.size. */
  intensity: number;
  /** Part of the frame that fills the frame at the peak. It has the shape of the frame, and is
   * larger than the intensity asks for when the subject needs more room. */
  window: { x: number; y: number; size: number };
}
/** The smallest window that does not magnify more than the intensity. */
export const zoomWindowSize = (intensity: number) => Math.ceil(ZOOM_UNIT / intensity);
export const MAX_ZOOM_WINDOW = zoomWindowSize(MIN_ZOOM_INTENSITY);

export function restoreZoom(value: unknown): ZoomV1 {
  const d = object(value, [
      "schemaVersion",
      "startUs",
      "endUs",
      "easeInUs",
      "easeOutUs",
      "easing",
      "intensity",
      "window",
    ]),
    w = object(d.window, ["x", "y", "size"]);
  if (d.schemaVersion !== "1.0.0") throw new DomainError("Unsupported zoom schema version.");
  const start = microseconds(d.startUs as string),
    end = microseconds(d.endUs as string),
    easeIn = microseconds(d.easeInUs as string),
    easeOut = microseconds(d.easeOutUs as string);
  if (end - start < BigInt(MIN_ZOOM_US)) throw new DomainError("A zoom is too short or negative.");
  if (easeIn + easeOut > end - start) throw new DomainError("Zoom moves are longer than the zoom.");
  if (!ZOOM_EASINGS.includes(d.easing as ZoomEasing))
    throw new DomainError("Unsupported zoom easing.");
  const intensity = numeric(d.intensity, MIN_ZOOM_INTENSITY, MAX_ZOOM_INTENSITY),
    size = numeric(w.size, zoomWindowSize(intensity), MAX_ZOOM_WINDOW, true);
  return {
    schemaVersion: "1.0.0",
    startUs: String(start),
    endUs: String(end),
    easeInUs: String(easeIn),
    easeOutUs: String(easeOut),
    easing: d.easing as ZoomEasing,
    intensity,
    window: {
      x: numeric(w.x, 0, ZOOM_UNIT - size, true),
      y: numeric(w.y, 0, ZOOM_UNIT - size, true),
      size,
    },
  };
}
/** Whether the zoom is active at some time of a source range. */
export const zoomOverlaps = (
  zoom: Pick<ZoomV1, "startUs" | "endUs">,
  startUs: bigint | string,
  endUs: bigint | string,
) => BigInt(zoom.startUs) < BigInt(endUs) && BigInt(startUs) < BigInt(zoom.endUs);

/** Share of the zoom reached at a share of the move. Rises from 0 to 1 and never overshoots, which
 * is what keeps every window between the full frame and the planned one. */
export function easeZoom(easing: ZoomEasing, share: number): number {
  const t = Math.min(1, Math.max(0, share));
  switch (easing) {
    case "linear":
      return t;
    case "ease-in":
      return t * t * t;
    case "ease-out":
      return 1 - (1 - t) ** 3;
    case "ease-in-out":
      return t < 0.5 ? 4 * t * t * t : 1 - 4 * (1 - t) ** 3;
  }
}
/** What the frame shows: magnification, and the visible window as parts of the frame. */
export interface ZoomView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
  readonly size: number;
}
/** The view at a source time, or null while the zoom is not active. The magnification follows the
 * easing, forwards into the zoom and mirrored out of it, around one fixed point of the frame. */
export function zoomAt(zoom: ZoomV1, timeUs: number): ZoomView | null {
  const start = Number(zoom.startUs),
    end = Number(zoom.endUs),
    easeIn = Number(zoom.easeInUs),
    easeOut = Number(zoom.easeOutUs);
  if (timeUs < start || timeUs >= end) return null;
  const share =
      timeUs < start + easeIn
        ? (timeUs - start) / easeIn
        : timeUs > end - easeOut
          ? (end - timeUs) / easeOut
          : 1,
    peak = ZOOM_UNIT / zoom.window.size,
    scale = 1 + (peak - 1) * easeZoom(zoom.easing, share),
    size = 1 / scale,
    // The part of the way from the full frame to the planned window. Every edge moves by it.
    moved = (1 - size) / (1 - 1 / peak);
  return {
    scale,
    x: (moved * zoom.window.x) / ZOOM_UNIT,
    y: (moved * zoom.window.y) / ZOOM_UNIT,
    size,
  };
}
