/** US-307: pure, deterministic highlight segmentation and selection over transcript words.
 *
 * Scores come from an untrusted model. They only rank units that this file derives from the
 * transcript: every position, boundary, duration and ordering rule is decided here. All times are
 * half-open integer microseconds in source-media coordinates (ADR-008). */
import { DomainError } from "../../kernel/error.js";
import { frameTime, type FrameRate } from "../../kernel/time.js";

export const HIGHLIGHT_MIN_TARGET_US = 3_000_000n;
export const HIGHLIGHT_MAX_TARGET_US = 600_000_000n;
export const HIGHLIGHT_MAX_UNITS = 240;
/** One command each, plus the ripple delete, stays inside the 100 command limit of a proposal. */
export const HIGHLIGHT_MAX_PIECES = 99;
/** Percent of the requested duration that the result may differ by. */
export const HIGHLIGHT_TOLERANCE_PERCENT = 10n;

export const SENTENCE_PAUSE_US = 700_000n;
const JOIN_GAP_US = 1_000_000n;
const MIN_UNIT_US = 1_200_000n;
export const MAX_SENTENCE_US = 15_000_000n;
const MAX_MERGED_US = 30_000_000n;
const LEAD_US = 80_000n;
const TAIL_US = 120_000n;
const MAX_WORDS = 54_000;
const BUCKETS = 400n;
const HOOK_ATTEMPTS = 5;
const PARTIAL_ATTEMPTS = 50;
/** A new cut has to be worth a quarter of a second of perfectly scored speech. */
const CUT_PENALTY = 1000n * 250_000n;

export interface HighlightWord {
  readonly text: string;
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface HighlightSource {
  /** Every word of the source, ordered and non-overlapping, including words outside the window. */
  readonly words: readonly HighlightWord[];
  /** The part of the source that the clip shows. */
  readonly window: { readonly startUs: bigint; readonly endUs: bigint };
  readonly frameRate: FrameRate;
}
export interface HighlightUnit {
  readonly index: number;
  /** Inclusive positions in `words`. */
  readonly firstWord: number;
  readonly lastWord: number;
  readonly startUs: bigint;
  readonly endUs: bigint;
  readonly text: string;
}
/** Integers from 0 to 100. A unit without a score is never selected. */
export interface HighlightScore {
  readonly unit: number;
  readonly relevance: number;
  readonly clarity: number;
  readonly hook: number;
}
export type HighlightRefusalCode =
  | "invalid_target"
  | "no_transcript"
  | "source_too_short"
  | "source_too_long"
  | "too_many_cuts"
  | "no_feasible_selection";
export interface HighlightRefusal {
  readonly code: HighlightRefusalCode;
  readonly requestedUs: bigint;
  /** Speech that could have been used, where that is known. */
  readonly availableUs: bigint | null;
}
export interface SelectedHighlight {
  readonly unit: number;
  readonly role: "hook" | "body";
  /** True when the unit was shortened at a word boundary to reach the duration. */
  readonly shortened: boolean;
}
export interface HighlightPiece {
  readonly startUs: bigint;
  readonly endUs: bigint;
  /** Where the piece begins in the result: always the time of a frame. */
  readonly offsetUs: bigint;
  /** Units in this uninterrupted piece of the source, in order. */
  readonly units: readonly SelectedHighlight[];
}
export type HighlightUnits =
  | { readonly ok: true; readonly units: readonly HighlightUnit[] }
  | { readonly ok: false; readonly refusal: HighlightRefusal };
export type HighlightSelection =
  | { readonly ok: true; readonly pieces: readonly HighlightPiece[]; readonly durationUs: bigint }
  | { readonly ok: false; readonly refusal: HighlightRefusal };

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const refuse = (
  code: HighlightRefusalCode,
  requestedUs: bigint,
  availableUs: bigint | null = null,
) => ({ ok: false as const, refusal: { code, requestedUs, availableUs } });

/** Inclusive bounds of an acceptable result. */
export function highlightTolerance(targetUs: bigint): { minUs: bigint; maxUs: bigint } {
  return {
    minUs: (targetUs * (100n - HIGHLIGHT_TOLERANCE_PERCENT) + 99n) / 100n,
    maxUs: (targetUs * (100n + HIGHLIGHT_TOLERANCE_PERCENT)) / 100n,
  };
}

function checkSource({ words, window }: HighlightSource): void {
  if (window.startUs < 0n || window.startUs >= window.endUs || words.length > MAX_WORDS)
    throw new DomainError("Invalid highlight source.");
  let previous = 0n;
  for (const w of words) {
    if (w.startUs < previous || w.startUs >= w.endUs)
      throw new DomainError("Highlight words must be ordered and must not overlap.");
    previous = w.endUs;
  }
}

/** Latin, Arabic, Urdu, Devanagari and CJK sentence ends, optionally followed by a closing mark. */
export const SENTENCE_END = /[.!?…؟۔।。！？]["'’”»)\]]*$/u;

interface Range {
  readonly from: number;
  readonly to: number;
}

/** First index in [from, to) where `test` holds, or `to`. It has to stay true after that. */
function firstWhere(from: number, to: number, test: (index: number) => boolean): number {
  let low = from,
    high = to;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (test(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}
/**
 * Index of the largest value in [from, to): the first one or the last one when several are equal.
 * A long sentence can need one split per word, so each split must not read the whole sentence.
 */
function largestIn(values: readonly bigint[]) {
  const table = (keepsLeft: (left: bigint, right: bigint) => boolean) => {
    const levels = [Int32Array.from(values, (_, i) => i)];
    for (let width = 1; 2 * width <= values.length; width *= 2) {
      const half = levels.at(-1)!;
      levels.push(
        Int32Array.from({ length: values.length - 2 * width + 1 }, (_, i) => {
          const left = half[i]!,
            right = half[i + width]!;
          return keepsLeft(values[left]!, values[right]!) ? left : right;
        }),
      );
    }
    return (from: number, to: number) => {
      const level = 31 - Math.clz32(to - from),
        left = levels[level]![from]!,
        right = levels[level]![to - 2 ** level]!;
      return keepsLeft(values[left]!, values[right]!) ? left : right;
    };
  };
  return { first: table((a, b) => a >= b), last: table((a, b) => a > b) };
}

/**
 * Sentence-level candidate units. A unit ends at sentence punctuation or at a clear pause. A long
 * sentence is divided at its widest word gap and a very short one joins its neighbour. Units are
 * then merged until at most `maxUnits` remain. Shot boundaries are not used: US-206 is absent.
 */
export function segmentHighlightUnits(
  source: HighlightSource,
  options: { readonly targetUs: bigint; readonly maxUnits: number },
): HighlightUnits {
  const { words, window } = source,
    { targetUs, maxUnits } = options;
  checkSource(source);
  if (!Number.isSafeInteger(maxUnits) || maxUnits < 1 || maxUnits > HIGHLIGHT_MAX_UNITS)
    throw new DomainError("Invalid highlight unit limit.");
  if (targetUs < HIGHLIGHT_MIN_TARGET_US || targetUs > HIGHLIGHT_MAX_TARGET_US)
    return refuse("invalid_target", targetUs);
  const first = words.findIndex((w) => w.startUs >= window.startUs && w.endUs <= window.endUs);
  if (first < 0) return refuse("no_transcript", targetUs, 0n);
  let last = first;
  while (last + 1 < words.length && words[last + 1]!.endUs <= window.endUs) last++;

  const span = (r: Range) => words[r.to]!.endUs - words[r.from]!.startUs;
  const gapAfter = (word: number) => words[word + 1]!.startUs - words[word]!.endUs;
  const sentences: Range[] = [];
  for (let from = first, i = first; i <= last; i++)
    if (
      i === last ||
      SENTENCE_END.test(words[i]!.text.trim()) ||
      gapAfter(i) >= SENTENCE_PAUSE_US
    ) {
      sentences.push({ from, to: i });
      from = i + 1;
    }

  const longest = min(MAX_SENTENCE_US, targetUs / 2n);
  const divided: Range[] = [];
  const pending = sentences.reverse();
  let widestGap: ReturnType<typeof largestIn> | undefined;
  while (pending.length) {
    const r = pending.pop()!;
    if (span(r) <= longest || r.from === r.to) {
      divided.push(r);
      continue;
    }
    // Widest gap, then nearest to the middle, away from the edges so no fragment is left over.
    const middle = words[r.from]!.startUs + span(r) / 2n,
      margin = span(r) / 4n;
    const endsFrom = (time: bigint, from: number, to: number) =>
      firstWhere(from, to, (i) => words[i]!.endUs >= time);
    let low = endsFrom(middle - margin, r.from, r.to),
      high = endsFrom(middle + margin + 1n, low, r.to);
    if (low === high) [low, high] = [r.from, r.to];
    widestGap ??= largestIn(words.slice(0, -1).map((_, i) => gapAfter(i)));
    // Of equal gaps, the last one before the middle and the first one after it are the nearest.
    const center = endsFrom(middle, low, high),
      before = center > low ? widestGap.last(low, center) : null,
      after = center < high ? widestGap.first(center, high) : null;
    let best = (before ?? after)!;
    if (before !== null && after !== null) {
      const wider = gapAfter(after) - gapAfter(before),
        nearer = middle - words[before]!.endUs - (words[after]!.endUs - middle);
      if (wider > 0n || (wider === 0n && nearer > 0n)) best = after;
    }
    pending.push({ from: best + 1, to: r.to }, { from: r.from, to: best });
  }

  const merge = (
    ranges: readonly Range[],
    limit: bigint,
    wanted: (a: Range, b: Range) => boolean,
  ) =>
    ranges.reduce<Range[]>((merged, r) => {
      const previous = merged.at(-1);
      const joined = previous && { from: previous.from, to: r.to };
      if (joined && span(joined) <= limit && wanted(previous, r))
        merged[merged.length - 1] = joined;
      else merged.push(r);
      return merged;
    }, []);
  let ranges = merge(
    divided,
    longest,
    (a, b) => gapAfter(a.to) <= JOIN_GAP_US && (span(a) < MIN_UNIT_US || span(b) < MIN_UNIT_US),
  );
  const widest = min(MAX_MERGED_US, targetUs / 2n);
  for (let step = 1n; step <= 8n && ranges.length > maxUnits; step++)
    ranges = merge(ranges, (widest * step) / 8n, () => true);
  if (ranges.length > maxUnits) return refuse("source_too_long", targetUs);

  const units = ranges.map((r, index) => ({
    index,
    firstWord: r.from,
    lastWord: r.to,
    startUs: words[r.from]!.startUs,
    endUs: words[r.to]!.endUs,
    text: words
      .slice(r.from, r.to + 1)
      .map((w) => w.text.trim())
      .join(" "),
  }));
  // Everything the source offers, before any model is asked to score it.
  const availableUs = piecesOf(
    source,
    units.map((unit) => ({ unit, to: unit.lastWord, role: "body" as const })),
  ).durationUs;
  return availableUs < highlightTolerance(targetUs).minUs
    ? refuse("source_too_short", targetUs, availableUs)
    : { ok: true, units };
}

function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b);
}
/** Shortest run of frames that lasts a whole number of microseconds, or 1 when that is too long. */
export function exactFrameStep(rate: FrameRate): bigint {
  const step = rate.numerator / gcd(rate.numerator, 1_000_000n * rate.denominator);
  return step <= 12n ? step : 1n;
}
/** First frame that starts at or after `time`. */
export function firstFrameFrom(time: bigint, rate: FrameRate): bigint {
  let index = (time * rate.numerator) / (1_000_000n * rate.denominator);
  while (index > 0n && frameTime(index - 1n, rate) >= time) index--;
  while (frameTime(index, rate) < time) index++;
  return index;
}

/** Fewest frames that last at least `durationUs`. */
const framesFor = (durationUs: bigint, rate: FrameRate) => {
  const unit = 1_000_000n * rate.denominator;
  return (durationUs * rate.numerator + unit - 1n) / unit;
};
/** Whole microseconds that fit in `frames` frames, wherever in the result they begin. */
const framesUs = (frames: bigint, rate: FrameRate) =>
  (frames * 1_000_000n * rate.denominator) / rate.numerator;

/**
 * Cut points for the words `r`. Both stay in the gaps next to the first and last word, so a cut
 * never falls inside a word. Inside the gaps the piece grows until it lasts a whole number of
 * frames, and it starts on a source frame where it can, because the renderer can then use its
 * frame-exact path. Without enough room the end is the exact word boundary, and `piecesOf`
 * leaves the rest of the last frame empty.
 */
function cutPoints(source: HighlightSource, r: Range): { startUs: bigint; endUs: bigint } {
  const { words, window, frameRate: rate } = source;
  const first = words[r.from]!.startUs,
    last = words[r.to]!.endUs,
    lowest = max(window.startUs, words[r.from - 1]?.endUs ?? 0n),
    highest = min(window.endUs, words[r.to + 1]?.startUs ?? window.endUs);
  const startUs = min(first, frameTime(firstFrameFrom(max(lowest, first - LEAD_US), rate), rate));

  const least = framesFor(last - startUs, rate),
    wantedUs = min(highest, last + TAIL_US) - startUs,
    most = (wantedUs * rate.numerator) / (1_000_000n * rate.denominator);
  // Whole steps have an exact duration, so the end is on a source frame as well.
  for (const step of [exactFrameStep(rate), 1n]) {
    const frames = max(least + ((step - (least % step)) % step), most - (most % step)),
      endUs = startUs + framesUs(frames, rate);
    if (endUs <= highest) return { startUs, endUs };
  }
  const earlier = highest - framesUs(least, rate);
  return earlier >= lowest ? { startUs: earlier, endUs: highest } : { startUs, endUs: last };
}

type RunLength = (from: number, to: number) => bigint;
/** Time that the piece with the words `from` to `to` takes in the result, in whole frames. The
 * search asks for the same few pieces again and again, so each one is worked out once. */
function runLengths(source: HighlightSource): RunLength {
  const known = new Map<number, bigint>();
  return (from, to) => {
    const key = from * MAX_WORDS + to;
    let length = known.get(key);
    if (length === undefined) {
      const { startUs, endUs } = cutPoints(source, { from, to });
      length = frameTime(framesFor(endUs - startUs, source.frameRate), source.frameRate);
      known.set(key, length);
    }
    return length;
  };
}

interface Choice {
  readonly unit: HighlightUnit;
  /** Last word that is kept; earlier than the unit's own last word when it is shortened. */
  readonly to: number;
  readonly role: "hook" | "body";
}
const joins = (words: readonly HighlightWord[], to: number, next: number) =>
  next === to + 1 && words[next]!.startUs - words[to]!.endUs <= JOIN_GAP_US;

/**
 * Choices in output order. Neighbours in the source stay one uninterrupted piece. Each piece
 * begins on the first frame after the one before it. The renderer moves a clip that begins between
 * two frames to the later one and drops the media before it, which would cut the opening word.
 */
function piecesOf(source: HighlightSource, choices: readonly Choice[]) {
  const runs: { from: number; to: number; units: SelectedHighlight[] }[] = [];
  for (const { unit, to, role } of choices) {
    const selected = { unit: unit.index, role, shortened: to !== unit.lastWord },
      previous = runs.at(-1);
    if (previous && joins(source.words, previous.to, unit.firstWord)) {
      previous.to = to;
      previous.units.push(selected);
    } else runs.push({ from: unit.firstWord, to, units: [selected] });
  }
  const rate = source.frameRate;
  let durationUs = 0n;
  const pieces = runs.map((r): HighlightPiece => {
    const cut = cutPoints(source, r),
      offsetUs = frameTime(firstFrameFrom(durationUs, rate), rate);
    durationUs = offsetUs + cut.endUs - cut.startUs;
    return { ...cut, offsetUs, units: r.units };
  });
  return { pieces, durationUs };
}

interface State {
  readonly parent: State | null;
  readonly unit: HighlightUnit;
  /** Duration of the pieces before the open run. */
  readonly closedUs: bigint;
  readonly run: Range;
  readonly totalUs: bigint;
  readonly value: bigint;
  readonly pieces: number;
}

/**
 * Chooses the units that fill `targetUs` within the tolerance. The unit with the strongest hook
 * opens the result and the others follow in source order, so the argument stays readable. A unit
 * is shortened at a word boundary only when no set of whole units fits.
 */
export function selectHighlights(
  source: HighlightSource,
  options: {
    readonly targetUs: bigint;
    readonly maxUnits: number;
    readonly scores: readonly HighlightScore[];
    /** Hard limit of the result, such as the cap of a platform. It only narrows the tolerance. */
    readonly maximumUs?: bigint;
  },
): HighlightSelection {
  const { targetUs, scores } = options;
  const segmented = segmentHighlightUnits(source, options);
  if (!segmented.ok) return segmented;
  const scoreOf = new Map<number, HighlightScore>();
  for (const s of scores) {
    if (
      !segmented.units[s.unit] ||
      scoreOf.has(s.unit) ||
      [s.relevance, s.clarity, s.hook].some((n) => !Number.isSafeInteger(n) || n < 0 || n > 100)
    )
      throw new DomainError("Highlight scores must name each known unit once, from 0 to 100.");
    scoreOf.set(s.unit, s);
  }
  const units = segmented.units.filter((u) => scoreOf.has(u.index));
  const quality = (u: HighlightUnit) => {
    const s = scoreOf.get(u.index)!;
    return BigInt(5 * s.relevance + 3 * s.clarity + 2 * s.hook);
  };
  const { minUs, maxUs: tolerated } = highlightTolerance(targetUs),
    maxUs = min(tolerated, options.maximumUs ?? tolerated);
  if (maxUs < minUs) return refuse("invalid_target", targetUs);
  const fits = (us: bigint) => us >= minUs && us <= maxUs;
  const availableUs = piecesOf(
    source,
    units.map((unit) => ({ unit, to: unit.lastWord, role: "body" })),
  ).durationUs;
  if (availableUs < minUs) return refuse("source_too_short", targetUs, availableUs);

  const better = (a: bigint, b: bigint) => (a > b ? -1 : a < b ? 1 : 0);
  const byQuality = [...units].sort((a, b) => better(quality(a), quality(b)) || a.index - b.index);
  const hooks = [...byQuality]
    .sort((a, b) => scoreOf.get(b.index)!.hook - scoreOf.get(a.index)!.hook)
    .slice(0, HOOK_ATTEMPTS);

  let crowded = false;
  const length = runLengths(source);
  const finish = (choices: readonly Choice[]) => {
    const result = piecesOf(source, choices);
    if (!fits(result.durationUs)) return null;
    if (result.pieces.length > HIGHLIGHT_MAX_PIECES) {
      crowded = true;
      return null;
    }
    return { ok: true as const, ...result };
  };
  const searched = hooks.map((hook) => {
    const found = search(source.words, length, units, hook, quality, maxUs);
    crowded ||= found.crowded;
    return { hook, states: found.states };
  });
  for (const { hook, states } of searched) {
    // Mean quality, lowered in proportion to the distance from the requested duration.
    const rank = (s: State) =>
      (s.value * 1_000_000n * min(s.totalUs, targetUs)) / (s.totalUs * max(s.totalUs, targetUs));
    const ranked = states
      .filter((s) => fits(s.totalUs))
      .sort((a, b) => better(rank(a), rank(b)) || better(b.totalUs, a.totalUs));
    for (const state of ranked) {
      const result = finish(choicesOf(state, hook));
      if (result) return result;
    }
  }
  for (const { hook, states } of searched) {
    const nearest = states
      .filter((s) => s.totalUs < minUs)
      .sort((a, b) => better(a.totalUs, b.totalUs) || better(a.value, b.value))
      .slice(0, PARTIAL_ATTEMPTS);
    for (const state of nearest) {
      const whole = choicesOf(state, hook),
        insertion = insertionsInto(source.words, length, state, whole);
      for (const unit of byQuality) {
        const found = insertion(unit);
        if (!found || unit.firstWord === unit.lastWord) continue;
        // A later last word always gives a longer result, so the latest one that fits is found
        // by bisection. That word is the only candidate: an earlier one only removes speech.
        const lasts = (to: number) => found.fixedUs + length(found.from, to),
          to = firstWhere(unit.firstWord, unit.lastWord, (i) => lasts(i) > maxUs) - 1;
        if (to < unit.firstWord || lasts(to) < minUs) continue;
        if (found.pieces > HIGHLIGHT_MAX_PIECES) {
          crowded = true;
          continue;
        }
        const choices = [...whole];
        choices.splice(found.at, 0, { unit, to, role: "body" });
        const result = finish(choices);
        if (result) return result;
      }
    }
  }
  return refuse(crowded ? "too_many_cuts" : "no_feasible_selection", targetUs, availableUs);
}

function choicesOf(state: State, hook: HighlightUnit): Choice[] {
  const body: Choice[] = [];
  for (let s: State = state; s.parent; s = s.parent)
    body.unshift({ unit: s.unit, to: s.unit.lastWord, role: "body" });
  return [{ unit: hook, to: hook.lastWord, role: "hook" }, ...body];
}

/**
 * What a shortened unit does to a set of whole units, without building the pieces again. The new
 * duration is `fixedUs` plus the length of the piece that ends with the unit. A shortened unit
 * never joins the unit after it, because its own last words lie between them.
 */
function insertionsInto(
  words: readonly HighlightWord[],
  length: RunLength,
  state: State,
  whole: readonly Choice[],
) {
  // First word of the uninterrupted piece that each choice belongs to.
  const runFrom: number[] = [];
  whole.forEach(({ unit }, i) => {
    const previous = whole[i - 1];
    runFrom.push(
      previous && joins(words, previous.to, unit.firstWord) ? runFrom[i - 1]! : unit.firstWord,
    );
  });
  const hook = whole[0]!,
    next = whole[1];
  // Only the opening piece can be divided: its second unit may follow the hook in the source
  // while an earlier unit comes between them in the output.
  let dividedUs = 0n;
  const divisible = next !== undefined && runFrom[1] === runFrom[0];
  if (divisible) {
    const to = whole[runFrom.lastIndexOf(runFrom[0]!)]!.to;
    dividedUs =
      length(hook.unit.firstWord, hook.to) +
      length(next.unit.firstWord, to) -
      length(hook.unit.firstWord, to);
  }
  return (unit: HighlightUnit) => {
    const at = firstWhere(1, whole.length, (i) => whole[i]!.unit.index >= unit.index);
    if (unit === hook.unit || whole[at]?.unit === unit) return null;
    const previous = whole[at - 1]!,
      joined = joins(words, previous.to, unit.firstWord),
      divided = divisible && at === 1,
      from = joined ? runFrom[at - 1]! : unit.firstWord;
    return {
      at,
      from,
      fixedUs:
        state.totalUs - (joined ? length(from, previous.to) : 0n) + (divided ? dividedUs : 0n),
      pieces: state.pieces + (joined ? 0 : 1) + (divided ? 1 : 0),
    };
  };
}

/** Bounded knapsack over the units in source order. Durations are exact; only pruning is coarse. */
function search(
  words: readonly HighlightWord[],
  length: RunLength,
  units: readonly HighlightUnit[],
  hook: HighlightUnit,
  quality: (u: HighlightUnit) => bigint,
  maxUs: bigint,
): { readonly states: readonly State[]; readonly crowded: boolean } {
  let crowded = false;
  const worth = (u: HighlightUnit) => quality(u) * (u.endUs - u.startUs);
  const opening = { from: hook.firstWord, to: hook.lastWord };
  const start: State = {
    parent: null,
    unit: hook,
    closedUs: 0n,
    run: opening,
    totalUs: length(opening.from, opening.to),
    value: worth(hook),
    pieces: 1,
  };
  if (start.totalUs > maxUs) return { states: [], crowded };
  let states: State[] = [start];
  for (const unit of units) {
    if (unit === hook) continue;
    const kept = new Map<number, State>(),
      unitWorth = worth(unit);
    const keep = (s: State) => {
      // States that the next unit can extend are not interchangeable with the others.
      const open = s === start ? 0 : s.run.to === unit.lastWord ? 1 : 2;
      const key = 3 * Number((s.totalUs * BUCKETS) / maxUs) + open,
        current = kept.get(key);
      if (!current || s.value > current.value) kept.set(key, s);
    };
    for (const s of states) {
      keep(s);
      const extended = joins(words, s.run.to, unit.firstWord);
      const run = extended
        ? { from: s.run.from, to: unit.lastWord }
        : { from: unit.firstWord, to: unit.lastWord };
      const closedUs = extended ? s.closedUs : s.totalUs,
        totalUs = closedUs + length(run.from, run.to),
        pieces = s.pieces + (extended ? 0 : 1);
      if (pieces > HIGHLIGHT_MAX_PIECES) crowded = true;
      else if (totalUs <= maxUs)
        keep({
          parent: s,
          unit,
          closedUs,
          run,
          totalUs,
          value: s.value + unitWorth - (extended ? 0n : CUT_PENALTY),
          pieces,
        });
    }
    states = [...kept.values()];
  }
  return { states, crowded };
}
