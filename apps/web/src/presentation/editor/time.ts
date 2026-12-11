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

/** Frames per timecode second: the rate rounded up (30 for 30000/1001, 24 for 24000/1001). */
export function nominalFps(rate: FrameRate): bigint {
  const numerator = BigInt(rate.numerator),
    denominator = BigInt(rate.denominator);
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Frame labels dropped at each minute boundary except every tenth minute (SMPTE ST 12-1 drop
 * frame), or 0n for non-drop timecode. Only 30000/1001 (29.97) and 60000/1001 (59.94) use drop
 * frame; every other rate, including 24000/1001 (23.976), uses non-drop frame.
 */
export function dropFrames(rate: FrameRate): bigint {
  const numerator = BigInt(rate.numerator),
    denominator = BigInt(rate.denominator);
  // Reduce first so 60000/2002 and 30000/1001 are treated alike.
  let a = numerator,
    b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  const n = numerator / a,
    d = denominator / a;
  if (d !== 1001n) return 0n;
  if (n === 30000n) return 2n;
  if (n === 60000n) return 4n;
  return 0n;
}

/**
 * SMPTE timecode of the frame that contains `us`, computed only with integer math on the frame
 * index (never floats on microseconds). The frame field is always below the nominal rate, and
 * every frame has exactly one label. Drop-frame timecode separates frames with ";"
 * (HH:MM:SS;FF), non-drop with ":" (HH:MM:SS:FF). Non-drop labels at 23.976 fps run 0.1 %
 * behind wall-clock time, as in any NLE; drop frame keeps 29.97 and 59.94 aligned with it.
 * Hours are not wrapped at 24.
 */
export function timecode(us: bigint, rate: FrameRate): string {
  const fps = nominalFps(rate);
  const drop = dropFrames(rate);
  let label = frameAt(us < 0n ? 0n : us, rate);
  if (drop > 0n) {
    const perMinute = fps * 60n - drop;
    const perTenMinutes = fps * 600n - drop * 9n;
    const tens = label / perTenMinutes,
      rest = label % perTenMinutes;
    label += drop * 9n * tens + (rest > drop ? drop * ((rest - drop) / perMinute) : 0n);
  }
  const frames = label % fps,
    totalSeconds = label / fps;
  const pad = (part: bigint) => String(part).padStart(2, "0");
  return `${pad(totalSeconds / 3600n)}:${pad((totalSeconds / 60n) % 60n)}:${pad(totalSeconds % 60n)}${drop > 0n ? ";" : ":"}${pad(frames)}`;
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
