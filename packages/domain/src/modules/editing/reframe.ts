/** Crop path of one clip as keyframed effect parameters (US-310). Pure data, no video access.
 * Times are source microseconds, the clock of inPoint and outPoint, so moving, trimming and
 * splitting a clip never rewrites a keyframe. */
import { DomainError } from "../../kernel/error.js";
import { microseconds } from "../../kernel/time.js";
import { object, list, numeric } from "./validation.js";

/** Target ratio and the exact composition it selects. */
export const REFRAME_ASPECTS = Object.freeze({
  "9:16": Object.freeze({ width: 1080, height: 1920 }),
  "1:1": Object.freeze({ width: 1080, height: 1080 }),
  "16:9": Object.freeze({ width: 1920, height: 1080 }),
});
export type ReframeAspect = keyof typeof REFRAME_ASPECTS;
/** `track` follows the keyframes, `center` is a fixed center crop, and `blur` shows the whole
 * picture over a blurred, frame-filling copy of itself. */
export type ReframeLayout = "track" | "center" | "blur";
export interface ReframeKeyframe {
  atUs: string;
  /** Top-left corner of the crop window in display-oriented source pixels. */
  x: number;
  y: number;
}
export interface ReframeSegment {
  startUs: string;
  endUs: string;
  layout: ReframeLayout;
  /** Linear interpolation between keyframes, held before the first and after the last. */
  keyframes: ReframeKeyframe[];
}
export interface ReframeV1 {
  schemaVersion: "1.0.0";
  aspect: ReframeAspect;
  /** Pixel space of the keyframes; absent when no segment has any. */
  source?: { width: number; height: number };
  segments: ReframeSegment[];
}
/** Segments plus keyframes, so that a snapshot stays far below the 1 MiB contract limits. */
export const MAX_CLIP_REFRAME_POINTS = 2000;
export const MAX_TIMELINE_REFRAME_POINTS = 8000;

export function reframeAspect(value: unknown): ReframeAspect {
  if (typeof value !== "string" || !Object.hasOwn(REFRAME_ASPECTS, value))
    throw new DomainError("Unsupported reframe aspect.");
  return value as ReframeAspect;
}
/** Largest window of the target ratio inside the source. It can only move along one axis. */
export function reframeWindow(
  source: { readonly width: number; readonly height: number },
  aspect: ReframeAspect,
): { width: number; height: number } {
  const { width, height } = REFRAME_ASPECTS[aspect];
  return source.width * height > source.height * width
    ? { width: (source.height * width) / height, height: source.height }
    : { width: source.width, height: (source.width * height) / width };
}
export function reframePoints(value: ReframeV1): number {
  return value.segments.reduce((sum, s) => sum + 1 + s.keyframes.length, 0);
}
export function restoreReframe(value: unknown): ReframeV1 {
  const d = object(value, ["schemaVersion", "aspect", "segments"], ["source"]);
  if (d.schemaVersion !== "1.0.0") throw new DomainError("Unsupported reframe schema version.");
  const aspect = reframeAspect(d.aspect);
  let source: ReframeV1["source"];
  if (d.source !== undefined) {
    const s = object(d.source, ["width", "height"]);
    source = { width: numeric(s.width, 2, 16384, true), height: numeric(s.height, 2, 16384, true) };
  }
  const raw = list(d.segments);
  if (raw.length === 0 || raw.length > MAX_CLIP_REFRAME_POINTS)
    throw new DomainError("Reframe segments are empty or exceed their bound.");
  const window = source && reframeWindow(source, aspect);
  let points = raw.length,
    previous: bigint | null = null;
  const segments = raw.map((item): ReframeSegment => {
    const s = object(item, ["startUs", "endUs", "layout", "keyframes"]),
      start = microseconds(s.startUs as string),
      end = microseconds(s.endUs as string),
      frames = list(s.keyframes);
    if (end <= start || (previous !== null && start !== previous))
      throw new DomainError("Reframe segments must be positive and contiguous.");
    previous = end;
    if (s.layout !== "track" && s.layout !== "center" && s.layout !== "blur")
      throw new DomainError("Unsupported reframe layout.");
    if ((s.layout === "track") !== frames.length > 0)
      throw new DomainError("Only a tracked segment has keyframes, and it needs one.");
    points += frames.length;
    if (points > MAX_CLIP_REFRAME_POINTS) throw new DomainError("Reframe path exceeds its bound.");
    let last = -1n;
    const keyframes = frames.map((frame) => {
      const k = object(frame, ["atUs", "x", "y"]),
        at = microseconds(k.atUs as string);
      if (!source || !window) throw new DomainError("Reframe keyframes need a source size.");
      if (at < start || at > end || at <= last)
        throw new DomainError("Reframe keyframes must be ordered inside their segment.");
      last = at;
      return {
        atUs: String(at),
        x: numeric(k.x, 0, source.width - window.width),
        y: numeric(k.y, 0, source.height - window.height),
      };
    });
    return { startUs: String(start), endUs: String(end), layout: s.layout, keyframes };
  });
  return { schemaVersion: "1.0.0", aspect, ...(source ? { source } : {}), segments };
}
/** Whether the path says what to show for every source time of the clip. */
export function reframeCovers(value: ReframeV1, inPoint: bigint, outPoint: bigint): boolean {
  return (
    BigInt(value.segments[0]!.startUs) <= inPoint &&
    BigInt(value.segments.at(-1)!.endUs) >= outPoint
  );
}
/** Drops what a trimmed or split clip can no longer show. The remaining path is unchanged. */
export function sliceReframe(value: ReframeV1, inPoint: bigint, outPoint: bigint): ReframeV1 {
  const segments = value.segments
    .filter((s) => BigInt(s.endUs) > inPoint && BigInt(s.startUs) < outPoint)
    .map((s) => {
      // The neighbours just outside the range still define the interpolation at its edges.
      const first = s.keyframes.filter((k) => BigInt(k.atUs) <= inPoint).length - 1,
        last = s.keyframes.findIndex((k) => BigInt(k.atUs) >= outPoint);
      return {
        ...s,
        keyframes: s.keyframes.slice(Math.max(0, first), last < 0 ? undefined : last + 1),
      };
    });
  return { ...value, segments };
}
/** Index of the last item that starts at or before the time; 0 when none does. */
function lastAt<T>(items: readonly T[], timeUs: number, start: (item: T) => string): number {
  let low = 0,
    high = items.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (Number(start(items[middle]!)) <= timeUs) low = middle;
    else high = middle - 1;
  }
  return low;
}
/** The picture layout at a source time. Media times are far below 2^53, so doubles are exact. */
export function reframeAt(
  value: ReframeV1,
  timeUs: number,
): { layout: ReframeLayout; x: number; y: number } {
  const { layout, keyframes } = value.segments[lastAt(value.segments, timeUs, (s) => s.startUs)]!;
  if (layout !== "track") return { layout, x: 0, y: 0 };
  const index = lastAt(keyframes, timeUs, (k) => k.atUs),
    a = keyframes[index]!,
    b = keyframes[index + 1],
    from = Number(a.atUs);
  if (!b || timeUs <= from) return { layout, x: a.x, y: a.y };
  const share = (timeUs - from) / (Number(b.atUs) - from);
  return { layout, x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
}
