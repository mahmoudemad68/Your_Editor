/** The moments of a source where its face carries the picture, so no B-roll may cover them (US-413).
 * They follow from the stored face detections alone. Times are source microseconds. */
import type { SourceRange } from "./broll-placement.js";

export interface FaceObservation {
  readonly atUs: bigint;
  /** Height of the face as a part of the frame, 0 to 1. */
  readonly height: number;
  readonly confidence: number;
}

/** Weaker detections are often a pattern in the background. */
const MIN_CONFIDENCE = 0.5;
/** A close-up fills a third of the frame, and is clearly closer than the usual shot of the video. */
const CLOSE_UP_HEIGHT = 0.35;
const CLOSE_UP_RATIO = 1.25;
/** A detection speaks for the time around it: the analysis looks a few times per second. */
const REACH_US = 250_000n;
/** Closer ones belong to the same moment. */
const JOIN_US = 500_000n;
/** After this long without a face, the viewer has to see who appears. */
const ABSENT_US = 1_000_000n;
const APPEAR_US = 1_500_000n;

/** Close-ups, and the first moment of a face that appears. Ordered and without overlap. */
export function faceCriticalRanges(observations: readonly FaceObservation[]): SourceRange[] {
  const seen = observations
      .filter((o) => o.confidence >= MIN_CONFIDENCE)
      .sort((a, b) => (a.atUs < b.atUs ? -1 : a.atUs > b.atUs ? 1 : 0)),
    heights = seen.map((o) => o.height).sort((a, b) => a - b),
    closeUp = Math.max(
      CLOSE_UP_HEIGHT,
      CLOSE_UP_RATIO * (heights[Math.floor(heights.length / 2)] ?? 0),
    ),
    ranges: { startUs: bigint; endUs: bigint }[] = [];
  let lastUs = -ABSENT_US;
  for (const { atUs, height } of seen) {
    const appears = atUs - lastUs >= ABSENT_US;
    lastUs = atUs;
    if (!appears && height < closeUp) continue;
    const startUs = atUs > REACH_US ? atUs - REACH_US : 0n,
      endUs = atUs + (appears ? APPEAR_US : REACH_US),
      previous = ranges.at(-1);
    if (previous && startUs <= previous.endUs + JOIN_US) {
      if (endUs > previous.endUs) previous.endUs = endUs;
    } else ranges.push({ startUs, endUs });
  }
  return ranges;
}
