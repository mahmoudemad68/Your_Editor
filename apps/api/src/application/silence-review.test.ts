import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SILENCE_REMOVAL_QUALIFICATION,
  assertSafeAutomaticSilenceRemoval,
} from "@editagent/analysis-core";
import { DomainError, applyCommand, applyInverse } from "@editagent/domain";
import {
  ASSET,
  CLIP,
  fixtureId,
  silenceEvidence,
  silenceTimeline,
  storedTimeline,
  type SilenceDocumentOptions,
} from "../fixtures/silence-timeline.js";
import {
  DEFAULT_SILENCE_PADDING_US,
  SilenceReviewConflict,
  confirmSilence,
  reviewSilence,
  silencePadding,
  type ProposedSilenceCut,
} from "./silence-review.js";

const PADDING = DEFAULT_SILENCE_PADDING_US;
const evidence = (options: Partial<SilenceDocumentOptions> = {}) =>
  silenceEvidence({ asset: ASSET, ...options });
const spans = (cuts: readonly ProposedSilenceCut[]) =>
  cuts.map((c) => [Number(c.source.startUs), Number(c.source.endUs)]);
const refusal = (code: string) => (error: unknown) =>
  error instanceof SilenceReviewConflict && error.code === code;

test("a proposal is deterministic, padded, on frames and carries its evidence", () => {
  const stored = silenceTimeline(),
    first = reviewSilence(stored, CLIP, PADDING, evidence());
  assert.deepEqual(first, reviewSilence(silenceTimeline(), CLIP, PADDING, evidence()));
  assert.equal(first.remaining, 0);
  assert.deepEqual(spans(first.cuts), [
    [0, 880_000],
    [2_120_000, 3_880_000],
    [6_120_000, 7_880_000],
  ]);
  assert.deepEqual(
    first.cuts.map((c) => c.loudestRmsDbfs),
    [-90, -70, null],
  );
  assert.deepEqual(first.cuts[1]!.silence, { startUs: 2_000_000n, endUs: 4_000_000n });
  assert.ok(first.cuts.every((c) => /^[a-f0-9]{64}$/.test(c.id)));
});

test("an ID belongs to one timeline version, analysis and padding", () => {
  const stored = silenceTimeline(),
    louder = silenceTimeline((s) => {
      s.tracks[0]!.clips[0]!.volumeDb = -1;
    }),
    // The same cuts, from an analysis with another word elsewhere.
    reanalysed = evidence({
      words: [
        [1_200_000, 1_700_000],
        [4_200_000, 5_800_000],
        [8_200_000, 9_500_000],
      ],
    }),
    ids = (...args: Parameters<typeof reviewSilence>) => reviewSilence(...args).cuts,
    all = [
      ids(stored, CLIP, PADDING, evidence()),
      ids(louder, CLIP, PADDING, evidence()),
      ids(stored, CLIP, PADDING, reanalysed),
      ids(stored, CLIP, PADDING + 1n, evidence()),
    ];
  for (const cuts of all) assert.deepEqual(spans(cuts), spans(all[0]!));
  assert.equal(new Set(all.flat().map((c) => c.id)).size, 12);
});

test("a cut keeps the padding around every word and speech region, also across a clip edge", () => {
  // The detector calls 2–4 s silent, but a word and a speech region lie inside it.
  const { cuts } = reviewSilence(
    silenceTimeline(),
    CLIP,
    PADDING,
    evidence({
      words: [[2_500_000, 2_700_000]],
      speech: [[3_200_000, 3_300_000]],
      silence: [[2_000_000, 4_000_000]],
    }),
  );
  assert.deepEqual(spans(cuts), [
    [2_120_000, 2_400_000],
    [2_800_000, 3_080_000],
    [3_400_000, 3_880_000],
  ]);
  // The clip starts at 3 s, 20 ms after a word that the clip before it keeps.
  const edge = silenceTimeline((s) => {
    const clip = s.tracks[0]!.clips[0]!;
    clip.inPoint = "3000000";
    clip.outPoint = "9000000";
  });
  const [cut] = reviewSilence(
    edge,
    CLIP,
    PADDING,
    evidence({ words: [[2_500_000, 2_980_000]], silence: [[2_900_000, 5_000_000]] }),
  ).cuts;
  // 3.08 s would respect the word but leave an 80 ms clip, so 100 ms stay (120 ms on the grid).
  assert.deepEqual(cut!.source, { startUs: 3_120_000n, endUs: 4_880_000n });
  assert.deepEqual(cut!.timeline, { startUs: 120_000n, endUs: 1_880_000n });
});

test("every confirmed subset gives exactly those cuts in one command with an exact undo", () => {
  const stored = silenceTimeline(),
    pinned = evidence(),
    { cuts } = reviewSilence(stored, CLIP, PADDING, pinned);
  for (let mask = 1; mask < 1 << cuts.length; mask++) {
    const chosen = cuts.filter((_, i) => mask & (1 << i)),
      confirmed = confirmSilence(
        stored,
        CLIP,
        PADDING,
        pinned,
        chosen.map((c) => c.id),
        fixtureId(100),
      );
    assert.deepEqual(confirmed.cuts, chosen);
    assert.equal(confirmed.command.type, "RemoveRanges");
    assert.equal(confirmed.command.schemaVersion, 3);
    const applied = applyCommand(stored.timeline, confirmed.command),
      removed = chosen.reduce((sum, c) => sum + c.source.endUs - c.source.startUs, 0n);
    assert.equal(applied.timeline.composition.durationUs, 10_000_000n - removed);
    assert.deepEqual(
      applyInverse(applied.timeline, applied.inverse).toSnapshot(),
      stored.timeline.toSnapshot(),
    );
  }
});

test("subsets stay exact at a rate whose frames are not whole microseconds", () => {
  const stored = silenceTimeline((s) => {
      s.composition.frameRate = { numerator: "30000", denominator: "1001" };
    }),
    pinned = evidence(),
    { cuts } = reviewSilence(stored, CLIP, 50_000n, pinned);
  assert.equal(cuts.length, 3);
  for (const cut of cuts)
    assert.deepEqual(confirmSilence(stored, CLIP, 50_000n, pinned, [cut.id], fixtureId(100)).cuts, [
      cut,
    ]);
});

test("tampered, foreign, repeated and missing IDs change nothing", () => {
  const stored = silenceTimeline(),
    pinned = evidence(),
    { cuts } = reviewSilence(stored, CLIP, PADDING, pinned),
    other = reviewSilence(stored, CLIP, 200_000n, pinned).cuts[0]!.id,
    good = cuts[0]!.id;
  for (const ids of [[], ["f".repeat(64)], [good, "f".repeat(64)], [other], [good, good]])
    assert.throws(
      () => confirmSilence(stored, CLIP, PADDING, pinned, ids, fixtureId(100)),
      DomainError,
    );
});

test("missing or unsuitable evidence proposes nothing", () => {
  const stored = silenceTimeline(),
    propose = (value: ReturnType<typeof evidence> | null) => () =>
      reviewSilence(stored, CLIP, PADDING, value);
  assert.throws(propose(null), refusal("analysis_unavailable"));
  assert.throws(
    propose(evidence({ durationUs: 11_000_000, words: [], silence: [[2_000_000, 4_000_000]] })),
    refusal("analysis_unavailable"),
  );
  assert.throws(propose(evidence({ audio: "not_available" })), refusal("silence_not_measured"));
  assert.throws(propose(evidence({ analyzer: "silero-vad" })), refusal("silence_not_measured"));
  assert.throws(
    propose(evidence({ transcript: "not_available" })),
    refusal("transcript_unavailable"),
  );
  assert.throws(() => reviewSilence(stored, fixtureId(99), PADDING, evidence()), DomainError);
});

test("a clip that is silent throughout, or has no usable silence, has no cuts", () => {
  for (const silence of [[[0, 10_000_000]], [], [[2_000_000, 2_250_000]]] as const)
    assert.deepEqual(
      reviewSilence(silenceTimeline(), CLIP, PADDING, evidence({ silence, words: [] })),
      { cuts: [], remaining: 0 },
    );
});

test("one edit holds 100 silences and the rest are reported and reachable afterwards", () => {
  const many = Array.from({ length: 120 }, (_, i) => [
      1_000_000 + i * 1_000_000,
      1_600_000 + i * 1_000_000,
    ]) as [number, number][],
    stored = silenceTimeline((s) => {
      s.sources[0]!.durationUs = "200000000";
      s.composition.durationUs = "200000000";
      s.tracks[0]!.clips[0]!.outPoint = "200000000";
    }),
    pinned = evidence({ silence: many, words: [], durationUs: 200_000_000 }),
    first = reviewSilence(stored, CLIP, PADDING, pinned);
  assert.equal(first.cuts.length, 100);
  assert.equal(first.remaining, 20);
  const { command } = confirmSilence(
      stored,
      CLIP,
      PADDING,
      pinned,
      first.cuts.map((c) => c.id),
      fixtureId(100),
    ),
    next = storedTimeline(applyCommand(stored.timeline, command).timeline),
    last = next.timeline.tracks[0]!.clips.at(-1)!;
  assert.equal(reviewSilence(next, last.id, PADDING, pinned).cuts.length, 20);
});

test("padding has a default and closed bounds, never below the CP2 word padding", () => {
  assert.equal(silencePadding(undefined), 100_000n);
  assert.equal(silencePadding("50000"), 50_000n);
  assert.equal(silencePadding("1000000"), 1_000_000n);
  for (const value of ["0", "49999", "1000001"])
    assert.throws(() => silencePadding(value), DomainError);
});

test("the automatic boundary still refuses the very cuts a creator may confirm", () => {
  const stored = silenceTimeline(),
    pinned = evidence(),
    { cuts } = reviewSilence(stored, CLIP, PADDING, pinned);
  assert.equal(SILENCE_REMOVAL_QUALIFICATION, "NOT_MET");
  for (const { source } of cuts)
    assert.throws(
      () =>
        assertSafeAutomaticSilenceRemoval(
          pinned.document,
          [{ startUs: String(source.startUs), endUs: String(source.endUs) }],
          stored.timeline.composition.frameRate,
        ),
      /CP2_NOT_MET/,
    );
});
