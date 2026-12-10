import type { EditorTimeline } from "../../editor-contract";

/** Seconds text → canonical integer microseconds (decimal string, ADR-008). No floats. */
export function secondsToUs(text: string): string {
  const match = /^(0|[1-9][0-9]{0,3})(?:\.([0-9]{1,6}))?$/.exec(text);
  if (!match || match[0] !== text)
    throw new Error("Enter non-negative seconds with at most six decimal places.");
  return String(BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0")));
}
/** Integer microseconds → shortest exact seconds text. */
export function seconds(value: string) {
  const us = BigInt(value);
  return `${us / 1_000_000n}.${String(us % 1_000_000n).padStart(6, "0")}`.replace(/\.?0+$/, "");
}

export type FrameRate = EditorTimeline["timeline"]["composition"]["frameRate"];
export const DEFAULT_RATE: FrameRate = { numerator: "30", denominator: "1" };

export function frameUs(index: bigint, rate: FrameRate): bigint {
  const divisor = BigInt(rate.numerator);
  return (index * BigInt(rate.denominator) * 1_000_000n + divisor - 1n) / divisor;
}

export function frameAt(us: bigint, rate: FrameRate): bigint {
  return (us * BigInt(rate.numerator)) / (BigInt(rate.denominator) * 1_000_000n);
}

export function timecode(us: bigint, rate: FrameRate): string {
  const wholeSeconds = us / 1_000_000n;
  const frame = frameAt(us, rate) - frameAt(wholeSeconds * 1_000_000n, rate);
  return [wholeSeconds / 3600n, (wholeSeconds / 60n) % 60n, wholeSeconds % 60n, frame]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function clockLabel(us: bigint): string {
  const seconds = us / 1_000_000n;
  return `${String(seconds / 60n).padStart(2, "0")}:${String(seconds % 60n).padStart(2, "0")}`;
}

export function percent(time: bigint, span: bigint): number {
  return span > 0n ? Number((time * 100_000n) / span) / 1000 : 0;
}

export type TimelineClipData = EditorTimeline["timeline"]["tracks"][number]["clips"][number];
export const clipStart = (clip: TimelineClipData) => BigInt(clip.timelineStartUs);
export const clipEnd = (clip: TimelineClipData) =>
  clipStart(clip) + BigInt(clip.outPoint) - BigInt(clip.inPoint);

/** Start of the frame that contains `us` (rational frame mapping, integer microseconds). */
export function snapToFrame(us: bigint, rate: FrameRate): bigint {
  return frameUs(frameAt(us, rate), rate);
}

/** Clamps a timeline time to [0, max]. */
export function clampUs(us: bigint, max: bigint): bigint {
  return us < 0n ? 0n : us > max ? max : us;
}

/**
 * Moves `frames` whole frames from the frame that contains `us`, by frame index (exact for
 * non-integer frame durations such as 30000/1001), clamped to [0, max] and frame-snapped.
 */
export function stepFrameIndex(us: bigint, frames: bigint, rate: FrameRate, max: bigint): bigint {
  const index = frameAt(us, rate) + frames;
  const at = index > 0n ? frameUs(index, rate) : 0n;
  return snapToFrame(clampUs(at, max), rate);
}
