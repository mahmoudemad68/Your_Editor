import assert from "node:assert/strict";
import { test } from "vitest";
import fc from "fast-check";
import { frameRate, frameTime } from "../../kernel/time.js";
import {
  HIGHLIGHT_MAX_TARGET_US,
  exactFrameStep,
  firstFrameFrom,
  highlightTolerance,
  segmentHighlightUnits,
  selectHighlights,
  type HighlightScore,
  type HighlightSelection,
  type HighlightSource,
  type HighlightWord,
} from "./highlights.js";

const S = 1_000_000n;
const fps = frameRate(25n, 1n);
interface Sentence {
  words: number;
  wordUs?: bigint;
  gapUs?: bigint;
  pauseUs?: bigint;
  end?: string;
}
function speech(sentences: readonly Sentence[], startUs = 0n) {
  const words: HighlightWord[] = [];
  let at = startUs;
  sentences.forEach((s, n) => {
    for (let i = 0; i < s.words; i++) {
      const last = i === s.words - 1;
      words.push({
        text: `s${n}w${i}${last ? (s.end ?? ".") : ""}`,
        startUs: at,
        endUs: at + (s.wordUs ?? 300_000n),
      });
      at += (s.wordUs ?? 300_000n) + (last ? (s.pauseUs ?? 400_000n) : (s.gapUs ?? 50_000n));
    }
  });
  return { words, endUs: at };
}
const sourceOf = (sentences: readonly Sentence[], rate = fps): HighlightSource => {
  const { words, endUs } = speech(sentences);
  return { words, window: { startUs: 0n, endUs }, frameRate: rate };
};
const score = (unit: number, relevance = 50, clarity = 50, hook = 50): HighlightScore => ({
  unit,
  relevance,
  clarity,
  hook,
});
const unitsOf = (source: HighlightSource, targetUs: bigint, maxUnits = 240) => {
  const result = segmentHighlightUnits(source, { targetUs, maxUnits });
  assert(
    result.ok,
    JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? String(v) : v)),
  );
  return result.units;
};
/** The acceptance criteria, stated independently of the implementation. */
function assertAcceptable(source: HighlightSource, targetUs: bigint, result: HighlightSelection) {
  assert(result.ok);
  const total = result.durationUs,
    rate = source.frameRate;
  let endUs = 0n;
  for (const p of result.pieces) {
    // The first frame after the piece before it: no opening is trimmed and no frame is blank.
    assert.equal(p.offsetUs, frameTime(firstFrameFrom(endUs, rate), rate));
    endUs = p.offsetUs + p.endUs - p.startUs;
  }
  assert.equal(total, endUs);
  assert(10n * total >= 9n * targetUs && 10n * total <= 11n * targetUs, `${total}/${targetUs}`);
  for (const { startUs, endUs } of result.pieces) {
    assert(startUs >= source.window.startUs && endUs <= source.window.endUs && startUs < endUs);
    for (const w of source.words)
      for (const cut of [startUs, endUs])
        assert(!(w.startUs < cut && cut < w.endUs), `cut ${cut} is inside ${w.text}`);
  }
}

test("sentences end at punctuation in several scripts, closing marks and clear pauses", () => {
  const sentence = (end: string, pauseUs = 100_000n) => ({ words: 6, end, pauseUs });
  const source = sourceOf([
    sentence("."),
    sentence("؟"),
    sentence('!"'),
    sentence("۔"),
    sentence("。"),
    sentence("", 900_000n),
    sentence(","),
    sentence("."),
  ]);
  const units = unitsOf(source, 10n * S);
  assert.deepEqual(
    units.map((u) => [u.index, u.firstWord, u.lastWord]),
    // The comma does not end a sentence: words 36 to 47 are one unit.
    [
      [0, 0, 5],
      [1, 6, 11],
      [2, 12, 17],
      [3, 18, 23],
      [4, 24, 29],
      [5, 30, 35],
      [6, 36, 47],
    ],
  );
  assert.equal(units[0]!.startUs, source.words[0]!.startUs);
  assert.equal(units[0]!.endUs, source.words[5]!.endUs);
  assert(units[1]!.text.endsWith("؟"));
});

test("a long sentence is divided at its widest gap and a short one joins its neighbour", () => {
  const words: HighlightWord[] = [
    ...speech([{ words: 10, end: "" }]).words,
    ...speech([{ words: 10 }], 4_000_000n).words,
    ...speech([{ words: 2 }, { words: 12 }], 8_000_000n).words,
  ];
  const source = { words, window: { startUs: 0n, endUs: 20n * S }, frameRate: fps };
  assert.deepEqual(
    unitsOf(source, 10n * S).map((u) => [u.firstWord, u.lastWord]),
    [
      [0, 9],
      [10, 21],
      [22, 33],
    ],
  );
  // One word that is longer than a unit may be stays whole.
  const long = sourceOf([{ words: 1, wordUs: 9n * S }]);
  assert.equal(unitsOf(long, 6n * S).length, 1);
});

test("units are merged to the limit, and an impossible limit is a typed refusal", () => {
  const source = sourceOf(Array.from({ length: 60 }, () => ({ words: 6 })));
  assert.equal(unitsOf(source, 60n * S).length, 60);
  const merged = unitsOf(source, 60n * S, 10);
  assert(merged.length <= 10);
  assert.deepEqual([merged[0]!.firstWord, merged.at(-1)!.lastWord], [0, 359]);
  const refused = segmentHighlightUnits(source, { targetUs: 5n * S, maxUnits: 10 });
  assert(!refused.ok && refused.refusal.code === "source_too_long");
});

test("words outside or across the edge of the clip are never candidates", () => {
  const { words } = speech(Array.from({ length: 10 }, () => ({ words: 6 })));
  const source = {
    words,
    window: { startUs: words[8]!.startUs + 1n, endUs: words[50]!.endUs - 1n },
    frameRate: fps,
  };
  const units = unitsOf(source, 6n * S);
  assert.deepEqual([units[0]!.firstWord, units.at(-1)!.lastWord], [9, 49]);
  assertAcceptable(
    source,
    12n * S,
    selectHighlights(source, {
      targetUs: 12n * S,
      maxUnits: 240,
      scores: unitsOf(source, 12n * S).map((u) => score(u.index)),
    }),
  );
});

test("the strongest hook opens the result and the rest follows in source order", () => {
  const source = sourceOf(Array.from({ length: 20 }, () => ({ words: 9 })));
  const targetUs = 14n * S;
  const scores = unitsOf(source, targetUs).map((u) =>
    score(u.index, [2, 5, 6, 12].includes(u.index) ? 95 : 10, 60, u.index === 12 ? 99 : 20),
  );
  const result = selectHighlights(source, { targetUs, maxUnits: 240, scores });
  assertAcceptable(source, targetUs, result);
  assert(result.ok);
  const order = result.pieces.flatMap((p) => p.units);
  assert.deepEqual(order[0], { unit: 12, role: "hook", shortened: false });
  const body = order.slice(1).map((u) => u.unit);
  assert.deepEqual(
    body,
    [...body].sort((a, b) => a - b),
  );
  for (const wanted of [2, 5, 6]) assert(body.includes(wanted));
  // Neighbours stay one uninterrupted piece.
  assert(
    result.pieces.some((p) =>
      p.units
        .map((u) => u.unit)
        .join()
        .includes("5,6"),
    ),
  );
  assert.deepEqual(result, selectHighlights(source, { targetUs, maxUnits: 240, scores }));
});

test("a maximum below the tolerance caps the result and one above it changes nothing", () => {
  const source = sourceOf(Array.from({ length: 30 }, (_, i) => ({ words: 5 + (i % 4) })));
  const targetUs = 20n * S;
  const scores = unitsOf(source, targetUs).map((u) => score(u.index, 50 + ((u.index * 7) % 50)));
  const run = (maximumUs?: bigint) =>
    selectHighlights(source, {
      targetUs,
      maxUnits: 240,
      scores,
      ...(maximumUs === undefined ? {} : { maximumUs }),
    });
  const free = run();
  assertAcceptable(source, targetUs, free);
  assert.deepEqual(run(60n * S), free);
  const { minUs } = highlightTolerance(targetUs);
  for (let cap = 19n * S; cap <= 22n * S; cap += 250_000n) {
    const capped = run(cap);
    assertAcceptable(source, targetUs, capped);
    assert(capped.ok && capped.durationUs <= cap, `cap ${cap}`);
  }
  const refused = run(minUs - 1n);
  assert(!refused.ok && refused.refusal.code === "invalid_target");
  // Takes 0.6 s, and took 5.1 s on an overloaded 4-core machine (load 22). Not a speed guard.
}, 30_000);

test("cuts use exact frames where the gap allows and exact word boundaries where it does not", () => {
  const onGrid = (time: bigint, rate = fps) => frameTime(firstFrameFrom(time, rate), rate) === time;
  const ntsc = frameRate(30000n, 1001n);
  const spaced = sourceOf(
    Array.from({ length: 12 }, () => ({ words: 9 })),
    ntsc,
  );
  const targetUs = 12n * S;
  const all = (source: HighlightSource) =>
    selectHighlights(source, {
      targetUs,
      maxUnits: 240,
      scores: unitsOf(source, targetUs).map((u) => score(u.index, u.index % 2 ? 90 : 10)),
    });
  const exact = all(spaced);
  assertAcceptable(spaced, targetUs, exact);
  assert(exact.ok);
  for (const p of exact.pieces) {
    assert(onGrid(p.startUs, ntsc) && onGrid(p.endUs, ntsc));
    // Whole steps have an exact duration, so later pieces stay on the grid as well.
    assert(onGrid(p.endUs - p.startUs, ntsc));
  }
  const tight = sourceOf(
    Array.from({ length: 12 }, () => ({ words: 9, wordUs: 333_333n, gapUs: 0n, pauseUs: 0n })),
  );
  const contiguous = all(tight);
  assertAcceptable(tight, targetUs, contiguous);
  assert(contiguous.ok && contiguous.pieces.some((p) => !onGrid(p.startUs)));
  // Room beside the words is used to fill the last frame, on whichever side it is.
  const narrow = sourceOf(
    Array.from({ length: 12 }, () => ({ words: 9, wordUs: 333_333n, gapUs: 0n, pauseUs: 41_000n })),
  );
  const filled = all(narrow);
  assertAcceptable(narrow, targetUs, filled);
  assert(filled.ok && filled.pieces.length > 1);
  for (const p of filled.pieces) assert(onGrid(p.endUs - p.startUs));
});

test("a unit is shortened at a word boundary only when whole units cannot reach the duration", () => {
  // Units of 4.9 s with 8 s pauses: one is too short and two are too long for 7 s.
  const source = sourceOf(
    Array.from({ length: 4 }, () => ({ words: 14, wordUs: 300_000n, pauseUs: 8n * S })),
  );
  const targetUs = 10_800_000n;
  const units = unitsOf(source, targetUs);
  assert.equal(units.length, 4);
  const seven = 7n * S;
  const small = selectHighlights(source, {
    targetUs: seven,
    maxUnits: 240,
    scores: unitsOf(source, seven).map((u) => score(u.index)),
  });
  assertAcceptable(source, seven, small);
  const result = selectHighlights(source, {
    targetUs: 13n * S,
    maxUnits: 240,
    scores: unitsOf(source, 13n * S).map((u) => score(u.index)),
  });
  assertAcceptable(source, 13n * S, result);
  assert(result.ok);
  const shortened = result.pieces.flatMap((p) => p.units).filter((u) => u.shortened);
  assert.equal(shortened.length, 1);
  assert.equal(shortened[0]!.role, "body");
});

test("impossible requests are typed refusals with the durations that explain them", () => {
  const source = sourceOf([{ words: 9 }, { words: 9 }]);
  const code = (targetUs: bigint, s = source) => {
    const r = segmentHighlightUnits(s, { targetUs, maxUnits: 240 });
    assert(!r.ok);
    return r.refusal;
  };
  assert.equal(code(1n * S).code, "invalid_target");
  assert.equal(code(HIGHLIGHT_MAX_TARGET_US + 1n).code, "invalid_target");
  const short = code(60n * S);
  assert.equal(short.code, "source_too_short");
  assert.equal(short.requestedUs, 60n * S);
  assert(short.availableUs! > 5n * S && short.availableUs! < 8n * S);
  assert.deepEqual(code(6n * S, { ...source, words: [] }), {
    code: "no_transcript",
    requestedUs: 6n * S,
    availableUs: 0n,
  });
  // Unscored units cannot be used, so too few scores are also too little speech.
  const few = selectHighlights(source, { targetUs: 6n * S, maxUnits: 240, scores: [score(0)] });
  assert(!few.ok && few.refusal.code === "source_too_short");
  // Two single words that cannot be divided: one misses the window, both exceed it.
  const blocks = sourceOf(Array.from({ length: 2 }, () => ({ words: 1, wordUs: 6n * S })));
  const none = selectHighlights(blocks, {
    targetUs: 9n * S,
    maxUnits: 240,
    scores: unitsOf(blocks, 9n * S).map((u) => score(u.index)),
  });
  assert(!none.ok && none.refusal.code === "no_feasible_selection");
});

test("more pieces than one proposal can hold is a typed refusal", () => {
  const source = sourceOf(
    Array.from({ length: 200 }, () => ({ words: 4, wordUs: 280_000n, pauseUs: 3n * S })),
  );
  const targetUs = 200n * S;
  const result = selectHighlights(source, {
    targetUs,
    maxUnits: 240,
    scores: unitsOf(source, targetUs).map((u) => score(u.index)),
  });
  assert(!result.ok && result.refusal.code === "too_many_cuts");
});

test("untrusted scores and malformed evidence are rejected, never clamped into a selection", () => {
  const source = sourceOf(Array.from({ length: 6 }, () => ({ words: 9 })));
  const select = (scores: readonly HighlightScore[], s = source) =>
    selectHighlights(s, { targetUs: 8n * S, maxUnits: 240, scores });
  for (const bad of [
    [score(6)],
    [score(-1)],
    [score(0.5)],
    [score(0), score(0)],
    [score(0, 101)],
    [score(0, 50, -1)],
    [score(0, 50, 50, Number.NaN)],
  ])
    assert.throws(() => select(bad), /scores/);
  const [a, b] = source.words as [HighlightWord, HighlightWord];
  assert.throws(() => select([], { ...source, words: [b, a] }), /ordered/);
  assert.throws(() => select([], { ...source, words: [{ ...a, endUs: a.startUs }] }), /ordered/);
  assert.throws(() => select([], { ...source, window: { startUs: 5n, endUs: 5n } }), /source/);
  for (const maxUnits of [0, 241, 1.5])
    assert.throws(() => segmentHighlightUnits(source, { targetUs: 8n * S, maxUnits }), /limit/);
});

test("frame helpers are exact for integer and NTSC rates", () => {
  assert.equal(exactFrameStep(frameRate(25n, 1n)), 1n);
  assert.equal(exactFrameStep(frameRate(30n, 1n)), 3n);
  assert.equal(exactFrameStep(frameRate(30000n, 1001n)), 3n);
  assert.equal(exactFrameStep(frameRate(59n, 1n)), 1n);
  assert.equal(firstFrameFrom(0n, fps), 0n);
  assert.equal(firstFrameFrom(40_000n, fps), 1n);
  assert.equal(firstFrameFrom(40_001n, fps), 2n);
  assert.deepEqual(highlightTolerance(45n * S), { minUs: 40_500_000n, maxUs: 49_500_000n });
  assert.deepEqual(highlightTolerance(3_000_001n), { minUs: 2_700_001n, maxUs: 3_300_001n });
});

test("every accepted selection keeps the duration, word and hook rules", () => {
  const sentence = fc.record({
    words: fc.integer({ min: 1, max: 25 }),
    wordUs: fc.bigInt({ min: 60_000n, max: 700_000n }),
    gapUs: fc.constantFrom(0n, 1n, 20_000n, 90_000n),
    pauseUs: fc.constantFrom(0n, 33_333n, 250_000n, 1_500_000n),
    end: fc.constantFrom(".", "؟", ""),
  });
  let accepted = 0;
  fc.assert(
    fc.property(
      fc.array(sentence, { minLength: 1, maxLength: 25 }),
      fc.bigInt({ min: 3n * S, max: 60n * S }),
      fc.constantFrom(fps, frameRate(30000n, 1001n), frameRate(60n, 1n), frameRate(47n, 3n)),
      fc.infiniteStream(fc.integer({ min: 0, max: 100 })),
      (sentences, targetUs, rate, random) => {
        const source = sourceOf(sentences, rate);
        const segmented = segmentHighlightUnits(source, { targetUs, maxUnits: 60 });
        if (!segmented.ok) return;
        const next = () => random.next().value as number;
        const scores = segmented.units.map((u) => score(u.index, next(), next(), next()));
        const result = selectHighlights(source, { targetUs, maxUnits: 60, scores });
        if (!result.ok) return;
        accepted++;
        assertAcceptable(source, targetUs, result);
        const chosen = result.pieces.flatMap((p) => p.units);
        assert.equal(new Set(chosen.map((u) => u.unit)).size, chosen.length);
        assert.deepEqual(
          chosen.map((u) => u.role),
          chosen.map((_, i) => (i ? "body" : "hook")),
        );
        const hooks = scores.map((s) => s.hook).sort((a, b) => b - a);
        // Only a hook that cannot be completed to the duration gives way to the next one.
        assert(scores[chosen[0]!.unit]!.hook >= hooks[Math.min(4, hooks.length - 1)]!);
      },
    ),
    { numRuns: 150, seed: 307 },
  );
  assert(accepted > 40, `only ${accepted} cases were accepted`);
}, 30_000);

test("a long sentence is divided near its middle, or anywhere when one word covers the middle", () => {
  const words: HighlightWord[] = [];
  let at = 0n;
  const add = (wordUs: bigint, gapUs: bigint, end = "") => {
    words.push({ text: `w${end}`, startUs: at, endUs: at + wordUs });
    at += wordUs + gapUs;
  };
  // No word ends near the middle, so the widest gap of the whole sentence is used.
  add(1_300_000n, 600_000n);
  add(12n * S, 100_000n);
  add(1_300_000n, 900_000n, ".");
  // Equal gaps: the one nearest to the middle is used.
  for (let i = 0; i < 12; i++) add(1_300_000n, 50_000n);
  const source = { words, window: { startUs: 0n, endUs: at }, frameRate: fps };
  assert.deepEqual(
    unitsOf(source, 30n * S).map((u) => [u.firstWord, u.lastWord]),
    [
      [0, 0],
      [1, 2],
      [3, 8],
      [9, 14],
    ],
  );
});

test("the worst cases at the tool limits stay far below the tool timeout and the run lease", () => {
  // Selection cannot be interrupted: the tool has 10 s and the run lease lasts 5 s. These inputs
  // took 4 to 66 s before the searches were bounded, and now take about 0.2 s.
  const limitMs = 2_000;
  const timed = (name: string, work: () => string, expected: string) => {
    const started = performance.now(),
      outcome = work(),
      tookMs = performance.now() - started;
    assert.equal(outcome, expected, name);
    assert(tookMs < limitMs, `${name} took ${Math.round(tookMs)} ms`);
  };
  const select = (source: HighlightSource, targetUs: bigint, maxUnits = 240) => {
    const scores = Array.from({ length: unitsOf(source, targetUs, maxUnits).length }, (_, i) =>
      score(i, (i * 37) % 101, (i * 53) % 101, (i * 71) % 101),
    );
    return () => {
      const result = selectHighlights(source, { targetUs, maxUnits, scores });
      if (result.ok) assertAcceptable({ ...source, words: [] }, targetUs, result);
      return result.ok ? "ok" : result.refusal.code;
    };
  };
  const dense = (sentences: number, words: number, wordUs: bigint, pauseUs = 1_500_000n) =>
    sourceOf(
      Array.from({ length: sentences }, () => ({ words, wordUs, gapUs: 0n, pauseUs })),
      frameRate(30n, 1n),
    );
  // Every set of whole units needs too many cuts, so each shortened unit is considered.
  timed("loop limit", select(dense(150, 40, 30_000n), 144n * S, 150), "too_many_cuts");
  timed("tool limit", select(dense(240, 40, 30_000n), 144n * S), "too_many_cuts");
  timed("word limit", select(dense(240, 225, 6_000n), 144n * S), "ok");
  timed("one uninterrupted talk", select(dense(240, 12, 200_000n, 300_000n), 600n * S), "ok");

  // One sentence of 54,000 words around a very long one. Each split removes a single word.
  const words: HighlightWord[] = [];
  let at = 0n;
  for (let i = 53_998n; i > 0n; i--) {
    words.push({ text: "w", startUs: at, endUs: at + 1n });
    at += 1n + i;
  }
  words.push({ text: "w", startUs: at, endUs: at * 4n });
  at *= 4n;
  words.push({ text: "w.", startUs: at, endUs: at + 300_000n });
  const source = { words, window: { startUs: 0n, endUs: at + S }, frameRate: fps };
  timed(
    "sentence limit",
    () => {
      const result = segmentHighlightUnits(source, { targetUs: 30n * S, maxUnits: 240 });
      return result.ok ? "ok" : result.refusal.code;
    },
    "ok",
  );
}, 60_000);

test("a half-hour source is selected in bounded time", () => {
  const source = sourceOf(Array.from({ length: 400 }, () => ({ words: 12 })));
  const targetUs = 60n * S,
    started = performance.now();
  const result = selectHighlights(source, {
    targetUs,
    maxUnits: 240,
    scores: unitsOf(source, targetUs).map((u) => score(u.index, (u.index * 37) % 101)),
  });
  assertAcceptable(source, targetUs, result);
  assert(performance.now() - started < 4_000);
}, 20_000);
