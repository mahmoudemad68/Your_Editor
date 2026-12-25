import assert from "node:assert/strict";
import { test } from "vitest";
import fc from "fast-check";
import { DomainError } from "../../kernel/error.js";
import { frameTime, snapToFrame } from "../../kernel/time.js";
import {
  MAX_RANGE_REMOVALS,
  planRangeRemoval,
  type RangeRemovalInput,
  type RangeRemovalSource,
} from "./range-removal.js";

const ms = (value: number) => BigInt(value) * 1000n;
const span = (start: number, end: number) => ({ startUs: ms(start), endUs: ms(end) });
const range = (start: number, end: number, source: RangeRemovalSource = "explicit") => ({
  ...span(start, end),
  source,
});
/** 10 s clip at 25 fps (40 ms frames), so millisecond expectations stay readable. */
function plan(change: Partial<RangeRemovalInput>) {
  return planRangeRemoval({
    clip: { inPointUs: 0n, outPointUs: ms(10000), timelineStartUs: 0n },
    otherClips: [],
    frameRate: { numerator: 25n, denominator: 1n },
    ranges: [],
    words: null,
    paddingUs: 0n,
    minimumClipUs: ms(200),
    ...change,
  });
}
const cuts = (change: Partial<RangeRemovalInput>) =>
  plan(change).removals.map((r) => [
    Number(r.source.startUs / 1000n),
    Number(r.source.endUs / 1000n),
  ]);

test("overlapping, adjacent, duplicate and unordered ranges merge and keep every source", () => {
  const ranges = [
    range(6000, 7000),
    range(1000, 2000, "filler"),
    range(1600, 2400, "repetition"),
    range(2400, 2800),
    range(1000, 2000, "filler"),
  ];
  const result = plan({ ranges });
  assert.deepEqual(cuts({ ranges }), [
    [1000, 2800],
    [6000, 7000],
  ]);
  assert.deepEqual(result.removals[0]!.requested, [ranges[1], ranges[2], ranges[3], ranges[4]]);
  assert.deepEqual(result.removals[1]!.requested, [ranges[0]]);
  assert.deepEqual(result.skipped, []);
});

test("padding is kept inside silences only, and not at the clip edges", () => {
  assert.deepEqual(cuts({ ranges: [range(1000, 2000, "silence")], paddingUs: ms(80) }), [
    [1080, 1920],
  ]);
  assert.deepEqual(cuts({ ranges: [range(1000, 2000, "filler")], paddingUs: ms(80) }), [
    [1000, 2000],
  ]);
  assert.deepEqual(
    cuts({
      ranges: [range(0, 1000, "silence"), range(9000, 10000, "silence")],
      paddingUs: ms(80),
    }),
    [
      [0, 920],
      [9080, 10000],
    ],
  );
  const consumed = plan({
    ranges: [range(1000, 1120, "silence"), range(3000, 4000)],
    paddingUs: ms(80),
  });
  assert.equal(consumed.removals.length, 1);
  assert.deepEqual(consumed.skipped, [range(1000, 1120, "silence")]);
});

test("filler, repetition and explicit edges snap to the nearest word boundary", () => {
  const words = [span(1000, 1400), span(1600, 2000), span(3000, 3400)];
  for (const source of ["filler", "repetition", "explicit"] as const) {
    // Starts just inside a word that is kept, ends just before the end of a removed word.
    assert.deepEqual(cuts({ words, ranges: [range(1360, 1920, source)] }), [[1400, 2000]]);
    // Starts just after the word began: the whole word goes.
    assert.deepEqual(cuts({ words, ranges: [range(1040, 1400, source)] }), [[1000, 1400]]);
  }
  // Both edges round to the same side of one word, so nothing is left to remove.
  assert.throws(() => plan({ words, ranges: [range(1040, 1080)] }), DomainError);
  // A word that began before the clip cannot pull the cut outside the clip.
  assert.deepEqual(
    cuts({
      clip: { inPointUs: ms(1080), outPointUs: ms(5080), timelineStartUs: 0n },
      words,
      ranges: [range(1120, 1400)],
    }),
    [[1080, 1400]],
  );
});

test("a silence never removes a word, even when its evidence overlaps speech", () => {
  const words = [span(2000, 2400), span(5000, 5400)];
  const ranges = [range(2200, 5200, "silence"), range(6000, 9000, "silence")];
  assert.deepEqual(cuts({ words, ranges, paddingUs: ms(40) }), [
    [2440, 4960],
    [6040, 8960],
  ]);
  assert.deepEqual(cuts({ words, ranges: [range(1000, 6000, "silence")], paddingUs: ms(40) }), [
    [1040, 1960],
    [2440, 4960],
    [5440, 5960],
  ]);
});

test("a short leftover is absorbed only when the transcript shows it has no words", () => {
  const ranges = [range(1000, 2000), range(2120, 2600)];
  // No evidence: keep the leftover by giving up the narrower cut.
  const unknown = plan({ ranges });
  assert.deepEqual(cuts({ ranges }), [[1000, 2000]]);
  assert.deepEqual(unknown.skipped, [ranges[1]]);
  assert.deepEqual(cuts({ ranges, words: [span(2000, 2120)] }), [[1000, 2000]]);
  const absorbed = plan({ ranges, words: [span(4000, 4400)] });
  assert.deepEqual(
    absorbed.removals.map((r) => [r.source.startUs, r.source.endUs]),
    [[ms(1000), ms(2600)]],
  );
  assert.deepEqual(absorbed.removals[0]!.requested, ranges);
  // The same rule applies to the head and the tail of the clip.
  const edges = [range(120, 1000), range(9000, 9880)];
  assert.throws(() => plan({ ranges: edges }), /safely/);
  assert.deepEqual(cuts({ ranges: edges, words: [] }), [
    [0, 1000],
    [9000, 10000],
  ]);
});

test("the minimum length also protects media clips on other tracks", () => {
  const ranges = [range(1000, 2000), range(5000, 6000)];
  // The second clip would keep only 40 ms after the first cut.
  const result = plan({
    ranges,
    otherClips: [span(0, 1000), span(1500, 2040), span(7000, 7100)],
  });
  assert.deepEqual(
    result.removals.map((r) => r.source.startUs),
    [ms(5000)],
  );
  assert.deepEqual(result.skipped, [ranges[0]]);
});

test("source coordinates map through the clip in point and placement", () => {
  const result = plan({
    clip: { inPointUs: ms(4000), outPointUs: ms(8000), timelineStartUs: ms(1000) },
    ranges: [range(5000, 6000)],
  });
  assert.deepEqual(result.removals[0]!.source, span(5000, 6000));
  assert.deepEqual(result.removals[0]!.timeline, span(2000, 3000));
});

test("invalid requests fail with a typed domain error", () => {
  for (const change of [
    { ranges: [] },
    { ranges: Array.from({ length: MAX_RANGE_REMOVALS + 1 }, () => range(0, 1000)) },
    { ranges: [range(1000, 1000)] },
    { ranges: [range(2000, 1000)] },
    { ranges: [{ startUs: -1n, endUs: 1000n, source: "explicit" as const }] },
    { ranges: [range(9000, 10001)] },
    { ranges: [range(1000, 2000, "music" as RangeRemovalSource)] },
    { ranges: [range(1000, 2000)], paddingUs: -1n },
    { ranges: [range(1000, 2000)], minimumClipUs: 0n },
    { ranges: [range(0, 10000)] },
    // Smaller than one frame.
    { ranges: [range(1001, 1010)] },
    // Words split one silence into more cuts than one proposal may hold.
    {
      ranges: [range(0, 10000, "silence")],
      words: Array.from({ length: 120 }, (_, i) => span(i * 80 + 40, i * 80 + 80)),
      minimumClipUs: ms(1),
    },
  ])
    assert.throws(() => plan(change), DomainError);
});

test("rates without a short exact frame run still cut on whole frames", () => {
  const rate = { numerator: 47n, denominator: 1n };
  const [cut] = plan({ frameRate: rate, ranges: [range(1000, 2000)] }).removals;
  assert.equal(cut!.timeline.startUs, snapToFrame(cut!.timeline.startUs, rate));
  assert.equal(cut!.timeline.endUs, snapToFrame(cut!.timeline.endUs, rate));
});

test("properties: cuts are disjoint, bounded, word-safe and keep later clips on the frame grid", () => {
  const rates = [
    [24000n, 1001n],
    [24n, 1n],
    [25n, 1n],
    [30000n, 1001n],
    [30n, 1n],
    [60000n, 1001n],
    [60n, 1n],
  ] as const;
  fc.assert(
    fc.property(
      fc.constantFrom(...rates),
      fc.array(
        fc.record({
          startUs: fc.bigInt(0n, 19_000_000n),
          lengthUs: fc.bigInt(1n, 3_000_000n),
          source: fc.constantFrom("silence", "filler", "repetition", "explicit" as const),
        }),
        { minLength: 1, maxLength: 12 },
      ),
      fc.option(
        fc.array(fc.tuple(fc.bigInt(20_000n, 400_000n), fc.bigInt(50_000n, 700_000n)), {
          maxLength: 40,
        }),
      ),
      fc.bigInt(0n, 200_000n),
      fc.bigInt(100_000n, 600_000n),
      ([numerator, denominator], raw, gaps, paddingUs, minimumClipUs) => {
        const frameRate = { numerator, denominator };
        const outPointUs = frameTime((20n * numerator) / denominator, frameRate);
        let at = 0n;
        const words =
          gaps?.flatMap(([gap, length]) => {
            const startUs = at + gap;
            at = startUs + length;
            return at <= outPointUs ? [{ startUs, endUs: at }] : [];
          }) ?? null;
        const ranges = raw.map((r) => ({
          source: r.source,
          startUs: r.startUs,
          endUs: r.startUs + r.lengthUs < outPointUs ? r.startUs + r.lengthUs : outPointUs,
        }));
        let result;
        try {
          result = plan({
            clip: { inPointUs: 0n, outPointUs, timelineStartUs: 0n },
            frameRate,
            ranges,
            words,
            paddingUs,
            minimumClipUs,
          });
        } catch (error) {
          assert.ok(error instanceof DomainError);
          return;
        }
        let previous = 0n,
          removed = 0n;
        for (const { timeline: cut, requested } of result.removals) {
          assert.ok(cut.startUs < cut.endUs && cut.endUs <= outPointUs);
          assert.ok(cut.startUs === previous || cut.startUs - previous >= minimumClipUs);
          assert.ok(requested.length > 0);
          previous = cut.endUs;
          removed += cut.endUs - cut.startUs;
          // The clip after the cut starts on the grid in both the source and the timeline.
          for (const time of [cut.startUs, cut.endUs, cut.endUs - removed, outPointUs - removed])
            assert.equal(snapToFrame(time, frameRate), time);
          if (requested.every((r) => r.source === "silence"))
            assert.ok(!words?.some((w) => w.startUs < cut.endUs && w.endUs > cut.startUs));
        }
        assert.ok(previous === outPointUs || outPointUs - previous >= minimumClipUs);
      },
    ),
    { numRuns: 500 },
  );
}, 30_000);
