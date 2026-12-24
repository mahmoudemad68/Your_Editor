/** US-309: pure planning of ripple cuts inside one clip. Half-open integer microseconds only. */
import { DomainError } from "../../kernel/error.js";
import { frameTime, type FrameRate } from "../../kernel/time.js";

export const RANGE_REMOVAL_SOURCES = Object.freeze([
  "silence",
  "filler",
  "repetition",
  "explicit",
] as const);
export type RangeRemovalSource = (typeof RANGE_REMOVAL_SOURCES)[number];
export const MAX_RANGE_REMOVALS = 100;

interface Span {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface RequestedRange extends Span {
  readonly source: RangeRemovalSource;
}
export interface RangeRemovalInput {
  /** Media window [inPointUs, outPointUs) placed 1:1 at timelineStartUs. */
  readonly clip: {
    readonly inPointUs: bigint;
    readonly outPointUs: bigint;
    readonly timelineStartUs: bigint;
  };
  /** Timeline windows of the other media clips, which the ripple also cuts. */
  readonly otherClips: readonly Span[];
  readonly frameRate: FrameRate;
  /** Source-media coordinates. */
  readonly ranges: readonly RequestedRange[];
  /** Ordered, non-overlapping word times in source coordinates; null when there is no evidence. */
  readonly words: readonly Span[] | null;
  readonly paddingUs: bigint;
  readonly minimumClipUs: bigint;
}
export interface PlannedRemoval {
  readonly timeline: Span;
  readonly source: Span;
  /** The caller's ranges that produced this removal. */
  readonly requested: readonly RequestedRange[];
}
export interface RangeRemovalPlan {
  /** Ascending, disjoint and never adjacent. */
  readonly removals: readonly PlannedRemoval[];
  /** Requested ranges that no removal covers. */
  readonly skipped: readonly RequestedRange[];
}
/** `free` edges sit on a word boundary and may move outward into the gap before the next word. */
interface Cut extends Span {
  readonly startFree: boolean;
  readonly endFree: boolean;
  readonly requested: ReadonlySet<number>;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const width = (s: Span) => s.endUs - s.startUs;

/**
 * Padding is source audio kept at each end of a silence. Filler, repetition and explicit
 * ranges snap to the nearest word boundary instead, so no part of a removed word stays audible.
 */
export function planRangeRemoval(input: RangeRemovalInput): RangeRemovalPlan {
  const { clip, ranges, words, minimumClipUs: minimum } = input;
  const media = { startUs: clip.inPointUs, endUs: clip.outPointUs };
  if (ranges.length < 1 || ranges.length > MAX_RANGE_REMOVALS)
    throw new DomainError("Range removal needs a bounded, nonempty range list.");
  if (input.paddingUs < 0n || minimum <= 0n)
    throw new DomainError("Invalid range removal padding or minimum clip length.");
  for (const r of ranges)
    if (
      !RANGE_REMOVAL_SOURCES.includes(r.source) ||
      r.startUs >= r.endUs ||
      r.startUs < media.startUs ||
      r.endUs > media.endUs
    )
      throw new DomainError("Removal range is empty, inverted or outside the clip.");

  const wanted = merge(
    ranges.flatMap((r, index) =>
      (r.source === "silence"
        ? silenceCuts(r, media, words ?? [], input.paddingUs)
        : wordCuts(r, media, words)
      ).map((c) => ({ ...c, requested: new Set([index]) })),
    ),
  );
  // Without a transcript a short leftover may be speech, so it is only absorbed with evidence.
  const speechless = (gap: Span) =>
    words !== null && !words.some((w) => w.startUs < gap.endUs && w.endUs > gap.startUs);
  const spaced = enforceMinimum(wanted, media, minimum, speechless);

  const offset = clip.timelineStartUs - clip.inPointUs;
  const shift = <T extends Span>(s: T, by: bigint): T => ({
    ...s,
    startUs: s.startUs + by,
    endUs: s.endUs + by,
  });
  const window = shift(media, offset);
  let cuts = snapToFrames(
    spaced.map((c) => shift(c, offset)),
    window,
    (words ?? []).map((w) => shift({ startUs: w.startUs, endUs: w.endUs }, offset)),
    minimum,
    input.frameRate,
  );
  for (const other of [window, ...input.otherClips])
    cuts = enforceMinimum(cuts, other, minimum, () => false);

  if (!cuts.length) throw new DomainError("No requested range can be removed safely.");
  if (cuts.length > MAX_RANGE_REMOVALS)
    throw new DomainError("Range removal exceeds its cut budget.");
  if (cuts.some((c) => c.startUs <= window.startUs && c.endUs >= window.endUs))
    throw new DomainError("Range removal cannot delete the whole clip.");
  const applied = new Set(cuts.flatMap((c) => [...c.requested]));
  return {
    removals: cuts.map((c) => ({
      timeline: { startUs: c.startUs, endUs: c.endUs },
      source: { startUs: c.startUs - offset, endUs: c.endUs - offset },
      requested: [...c.requested].sort((a, b) => a - b).map((i) => ranges[i]!),
    })),
    skipped: ranges.filter((_, i) => !applied.has(i)),
  };
}

/** A silence never removes a word: words split it, and padding stays next to retained audio. */
function silenceCuts(range: Span, media: Span, words: readonly Span[], padding: bigint) {
  const pieces: Span[] = [];
  let cursor = range.startUs;
  for (const w of words) {
    if (w.endUs <= cursor || w.startUs >= range.endUs) continue;
    pieces.push({ startUs: cursor, endUs: w.startUs });
    cursor = w.endUs;
  }
  pieces.push({ startUs: cursor, endUs: range.endUs });
  return pieces
    .map((p) => ({
      startUs: p.startUs === media.startUs ? p.startUs : p.startUs + padding,
      endUs: p.endUs === media.endUs ? p.endUs : p.endUs - padding,
      startFree: false,
      endFree: false,
    }))
    .filter((p) => p.startUs < p.endUs);
}

function wordCuts(range: Span, media: Span, words: readonly Span[] | null) {
  const snap = (time: bigint) => {
    const w = words?.find((w) => w.startUs < time && time < w.endUs);
    if (!w) return time;
    const nearest = time - w.startUs < w.endUs - time ? w.startUs : w.endUs;
    return min(max(nearest, media.startUs), media.endUs);
  };
  const cut = {
    startUs: snap(range.startUs),
    endUs: snap(range.endUs),
    startFree: words !== null,
    endFree: words !== null,
  };
  return cut.startUs < cut.endUs ? [cut] : [];
}

function join(a: Cut, b: Cut): Cut {
  const [start, end] = [a.startUs <= b.startUs ? a : b, a.endUs >= b.endUs ? a : b];
  return {
    startUs: start.startUs,
    endUs: end.endUs,
    startFree: a.startUs === b.startUs ? a.startFree && b.startFree : start.startFree,
    endFree: a.endUs === b.endUs ? a.endFree && b.endFree : end.endFree,
    requested: new Set([...a.requested, ...b.requested]),
  };
}

function merge(cuts: readonly Cut[]): Cut[] {
  const result: Cut[] = [];
  for (const cut of [...cuts].sort((a, b) =>
    a.startUs < b.startUs ? -1 : a.startUs > b.startUs ? 1 : 0,
  )) {
    const last = result.at(-1);
    if (last && cut.startUs <= last.endUs) result[result.length - 1] = join(last, cut);
    else result.push(cut);
  }
  return result;
}

/**
 * No piece that a cut leaves in `window` may be shorter than `minimum`. An absorbable piece joins
 * its neighbouring cuts; otherwise the narrower neighbour is given up, which only grows pieces.
 */
function enforceMinimum(
  cuts: readonly Cut[],
  window: Span,
  minimum: bigint,
  absorbable: (gap: Span) => boolean,
): Cut[] {
  const result = [...cuts];
  for (let i = 0; i <= result.length;) {
    const left = result[i - 1],
      right = result[i];
    const gap = {
      startUs: left ? max(left.endUs, window.startUs) : window.startUs,
      endUs: right ? min(right.startUs, window.endUs) : window.endUs,
    };
    const cutLeft = left !== undefined && left.endUs > window.startUs,
      cutRight = right !== undefined && right.startUs < window.endUs;
    if (width(gap) <= 0n || width(gap) >= minimum || (!cutLeft && !cutRight)) {
      i++;
      continue;
    }
    if (absorbable(gap)) {
      if (left && right) result.splice(i - 1, 2, join(left, right));
      else if (left) result[i - 1] = { ...left, endUs: gap.endUs, endFree: false };
      else result[i] = { ...right!, startUs: gap.startUs, startFree: false };
    } else {
      const dropLeft = cutLeft && (!cutRight || width(left) < width(right));
      result.splice(dropLeft ? i - 1 : i, 1);
    }
    i = 0;
  }
  return result;
}

function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b);
}

/**
 * Cuts start on the composition frame grid and span a whole number of `step` frames, the shortest
 * run whose duration is an exact number of microseconds (3 frames at 30 fps, 1 at 25 fps). Later
 * clips therefore ripple by an exact amount and stay on the grid, which the renderer needs in
 * order to use the FFmpeg cut path that ramps audio at every join.
 */
function snapToFrames(
  cuts: readonly Cut[],
  window: Span,
  words: readonly Span[],
  minimum: bigint,
  rate: FrameRate,
): Cut[] {
  const unit = 1000000n * rate.denominator;
  const exact = rate.numerator / gcd(rate.numerator, unit);
  // Unusual rates have no short exact run; whole frames are then the best available grid.
  const step = exact <= 12n ? exact : 1n;
  const at = (index: bigint) => frameTime(index, rate);
  const floor = (time: bigint) => {
    const index = (time * rate.numerator) / unit;
    return at(index + 1n) <= time ? index + 1n : index;
  };
  // Largest whole number of steps that fits; the loops below then advance at most one step.
  const fitting = (duration: bigint) => (max(duration, 0n) * rate.numerator) / unit / step;
  const result: Cut[] = [];
  for (const [index, cut] of cuts.entries()) {
    const previousEnd = result.at(-1)?.endUs ?? window.startUs;
    const nextStart = cuts[index + 1]?.startUs ?? window.endUs;
    let { startUs, endUs } = cut;
    // Outward limits for free edges: the neighbouring word and the minimum retained clip.
    const lowest = cut.startFree
      ? words.reduce((v, w) => (w.endUs <= startUs ? max(v, w.endUs) : v), previousEnd + minimum)
      : startUs;
    const highest = cut.endFree
      ? words.reduce((v, w) => (w.startUs >= endUs ? min(v, w.startUs) : v), nextStart - minimum)
      : endUs;
    if (cut.endUs === window.endUs && cut.startUs !== window.startUs) {
      // The clip end is fixed; look backwards for the start.
      const last = floor(endUs);
      const back = (frames: bigint) => endUs - (at(last) - at(last - frames));
      let frames = fitting(endUs - startUs) * step;
      while (frames <= last && back(frames) > startUs) frames += step;
      if (frames > last || back(frames) < min(lowest, startUs)) frames -= step;
      startUs = back(frames);
    } else {
      let first = floor(startUs);
      if (cut.startUs !== window.startUs) {
        if (at(first) < min(lowest, startUs)) first += 1n;
        startUs = at(first);
      }
      const base = startUs;
      const forward = (frames: bigint) => base + at(first + frames) - at(first);
      let frames = fitting(endUs - base) * step;
      while (forward(frames) < endUs) frames += step;
      if (forward(frames) > max(highest, endUs)) frames -= step;
      endUs = forward(frames);
    }
    if (startUs < endUs) result.push({ ...cut, startUs, endUs });
  }
  return result;
}
