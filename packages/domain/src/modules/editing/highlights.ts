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

const SENTENCE_PAUSE_US = 700_000n;
const JOIN_GAP_US = 1_000_000n;
const MIN_UNIT_US = 1_200_000n;
const MAX_SENTENCE_US = 15_000_000n;
const MAX_MERGED_US = 30_000_000n;
const LEAD_US = 80_000n;
const TAIL_US = 120_000n;
const MAX_WORDS = 54_000;
const BUCKETS = 400n;
const HOOK_ATTEMPTS = 5;
const PARTIAL_ATTEMPTS = 50;
const SHORTEN_SLACK_US = 2_500_000n;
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
const SENTENCE_END = /[.!?…؟۔।。！？]["'’”»)\]]*$/u;

interface Range {
  readonly from: number;
  readonly to: number;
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
  while (pending.length) {
    const r = pending.pop()!;
    if (span(r) <= longest || r.from === r.to) {
      divided.push(r);
      continue;
    }
    // Widest gap, then nearest to the middle, away from the edges so no fragment is left over.
    const middle = words[r.from]!.startUs + span(r) / 2n,
      margin = span(r) / 4n;
    let best = r.from,
      bestCentral = false;
    const distance = (i: number) => {
      const d = words[i]!.endUs - middle;
      return d < 0n ? -d : d;
    };
    for (let i = r.from; i < r.to; i++) {
      const central = distance(i) <= margin;
      if (
        i === r.from ||
        (central && !bestCentral) ||
        (central === bestCentral &&
          (gapAfter(i) > gapAfter(best) ||
            (gapAfter(i) === gapAfter(best) && distance(i) < distance(best))))
      ) {
        best = i;
        bestCentral = central;
      }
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

/**
 * Cut points for the words `r`. Both stay in the gaps next to the first and last word, so a cut
 * never falls inside a word. Inside the gap a frame boundary is preferred, because the renderer
 * can then use its frame-exact path. Without one the cut is the exact word boundary.
 */
function cutPoints(source: HighlightSource, r: Range): { startUs: bigint; endUs: bigint } {
  const { words, window, frameRate: rate } = source;
  const first = words[r.from]!.startUs,
    last = words[r.to]!.endUs,
    lowest = max(window.startUs, words[r.from - 1]?.endUs ?? 0n),
    highest = min(window.endUs, words[r.to + 1]?.startUs ?? window.endUs);
  let start: bigint | null = firstFrameFrom(max(lowest, first - LEAD_US), rate);
  if (frameTime(start, rate) > first) start = null;
  const startUs = start === null ? first : frameTime(start, rate);

  const wanted = min(highest, last + TAIL_US),
    earliest = firstFrameFrom(last, rate),
    exact = exactFrameStep(rate);
  const latest = (from: bigint, step: bigint) => {
    let frame = from;
    while (frameTime(frame + step, rate) <= wanted) frame += step;
    return frameTime(frame, rate);
  };
  const aligned =
    start === null ? earliest : earliest + ((exact - ((earliest - start) % exact)) % exact);
  if (frameTime(aligned, rate) <= highest) return { startUs, endUs: latest(aligned, exact) };
  if (frameTime(earliest, rate) <= highest) return { startUs, endUs: latest(earliest, 1n) };
  return { startUs, endUs: last };
}

interface Choice {
  readonly unit: HighlightUnit;
  /** Last word that is kept; earlier than the unit's own last word when it is shortened. */
  readonly to: number;
  readonly role: "hook" | "body";
}
const joins = (words: readonly HighlightWord[], to: number, next: number) =>
  next === to + 1 && words[next]!.startUs - words[to]!.endUs <= JOIN_GAP_US;

/** Choices in output order. Neighbours in the source stay one uninterrupted piece. */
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
  const pieces = runs.map((r) => ({ ...cutPoints(source, r), units: r.units }));
  return { pieces, durationUs: pieces.reduce((n, p) => n + p.endUs - p.startUs, 0n) };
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
  const { minUs, maxUs } = highlightTolerance(targetUs);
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
    const found = search(source, units, hook, quality, maxUs);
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
        used = new Set(whole.map((c) => c.unit.index));
      for (const unit of byQuality.filter((u) => !used.has(u.index)))
        for (let to = unit.lastWord - 1; to >= unit.firstWord; to--) {
          // Padding and a joined pause change this estimate by less than the slack.
          const estimate = state.totalUs + source.words[to]!.endUs - unit.startUs;
          if (estimate > maxUs + SHORTEN_SLACK_US) continue;
          if (estimate + SHORTEN_SLACK_US < minUs) break;
          const body = [...whole.slice(1), { unit, to, role: "body" as const }].sort(
            (a, b) => a.unit.index - b.unit.index,
          );
          const result = finish([whole[0]!, ...body]);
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

/** Bounded knapsack over the units in source order. Durations are exact; only pruning is coarse. */
function search(
  source: HighlightSource,
  units: readonly HighlightUnit[],
  hook: HighlightUnit,
  quality: (u: HighlightUnit) => bigint,
  maxUs: bigint,
): { readonly states: readonly State[]; readonly crowded: boolean } {
  let crowded = false;
  const length = (r: Range) => {
    const c = cutPoints(source, r);
    return c.endUs - c.startUs;
  };
  const worth = (u: HighlightUnit) => quality(u) * (u.endUs - u.startUs);
  const opening = { from: hook.firstWord, to: hook.lastWord };
  const start: State = {
    parent: null,
    unit: hook,
    closedUs: 0n,
    run: opening,
    totalUs: length(opening),
    value: worth(hook),
    pieces: 1,
  };
  if (start.totalUs > maxUs) return { states: [], crowded };
  let states: State[] = [start];
  for (const unit of units) {
    if (unit === hook) continue;
    const kept = new Map<string, State>();
    const keep = (s: State) => {
      // States that the next unit can extend are not interchangeable with the others.
      const open = s === start ? "start" : s.run.to === unit.lastWord ? "open" : "closed";
      const key = `${(s.totalUs * BUCKETS) / maxUs}:${open}`,
        current = kept.get(key);
      if (!current || s.value > current.value) kept.set(key, s);
    };
    for (const s of states) {
      keep(s);
      const extended = joins(source.words, s.run.to, unit.firstWord);
      const run = extended
        ? { from: s.run.from, to: unit.lastWord }
        : { from: unit.firstWord, to: unit.lastWord };
      const closedUs = extended ? s.closedUs : s.totalUs,
        totalUs = closedUs + length(run),
        pieces = s.pieces + (extended ? 0 : 1);
      if (pieces > HIGHLIGHT_MAX_PIECES) crowded = true;
      else if (totalUs <= maxUs)
        keep({
          parent: s,
          unit,
          closedUs,
          run,
          totalUs,
          value: s.value + worth(unit) - (extended ? 0n : CUT_PENALTY),
          pieces,
        });
    }
    states = [...kept.values()];
  }
  return { states, crowded };
}
