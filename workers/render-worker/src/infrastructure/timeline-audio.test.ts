import assert from "node:assert/strict";
import { test } from "node:test";
import { mapTimeline } from "@editagent/composition";
import { timelineAudio } from "../application/timeline-audio.js";
import { timelineFixture } from "./timeline-mapping.test.js";

type Input = ReturnType<typeof timelineFixture>;
type Clip = Input["props"]["timeline"]["tracks"][number]["clips"][number];
const uuid = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
/** Clips as [timeline start, source start, length] in milliseconds on one 25 fps track. */
function plan(spans: readonly (readonly [number, number, number])[], change?: (p: Input) => void) {
  const input = structuredClone(timelineFixture()),
    timeline = input.props.timeline,
    track = timeline.tracks[0]!;
  timeline.composition.frameRate = { numerator: "25", denominator: "1" };
  timeline.sources[0]!.durationUs = "60000000";
  track.transitions = [];
  track.clips = spans.map(([at, from, length], i): Clip => ({
    ...track.clips[0]!,
    id: uuid(1000 + i),
    timelineStartUs: String(at * 1000),
    inPoint: String(from * 1000),
    outPoint: String((from + length) * 1000),
  }));
  timeline.composition.durationUs = String(Math.max(...spans.map(([at, , l]) => at + l)) * 1000);
  change?.(input);
  return mapTimeline(input);
}
const source = timelineFixture().props.timeline.sources[0]!.id,
  audible = new Set([source]);
const ramps = (p: ReturnType<typeof plan>) =>
  timelineAudio(p, audible).parts.map((x) => [x.rampIn, x.rampOut]);

test("every join ramps at any clip count; the timeline's own ends do not", () => {
  const spans = Array.from({ length: 30 }, (_, i) => [i * 200, i * 400, 200] as const),
    { samples, parts } = timelineAudio(plan(spans), audible);
  assert.equal(samples, 6 * 48000);
  assert.equal(parts.length, 30);
  parts.forEach((p, i) =>
    assert.deepEqual(p, {
      sourceId: source,
      sourceStart: i * 19200,
      outputStart: i * 9600,
      samples: 9600,
      gain: 1,
      rampIn: i > 0,
      rampOut: i < 29,
    }),
  );
});

test("continuous sound across a split keeps its level; a change of level or a gap ramps", () => {
  assert.deepEqual(
    ramps(
      plan([
        [0, 0, 400],
        [400, 400, 400],
      ]),
    ),
    [
      [false, false],
      [false, false],
    ],
  );
  const joined = [
    [false, true],
    [true, false],
  ];
  assert.deepEqual(
    ramps(
      plan(
        [
          [0, 0, 400],
          [400, 400, 400],
        ],
        (p) => (p.props.timeline.tracks[0]!.clips[1]!.volumeDb = -6),
      ),
    ),
    joined,
  );
  assert.deepEqual(
    ramps(
      plan([
        [0, 0, 400],
        [800, 400, 400],
      ]),
    ),
    joined,
  );
});

test("sound stops at the cut, not at the end of its last frame, and silent sources have none", () => {
  // 410 ms on a 40 ms grid: the picture lasts 440 ms.
  const p = plan([
    [0, 1000, 410],
    [410, 5000, 390],
  ]);
  assert.deepEqual(
    timelineAudio(p, audible).parts.map((x) => [x.outputStart, x.sourceStart, x.samples]),
    [
      [0, 48000, 19680],
      // The second clip starts on the next frame, 30 ms into its source range.
      [21120, 241440, 17280],
    ],
  );
  assert.deepEqual(timelineAudio(p, new Set()).parts, []);
});

test("a split between two frames goes on without a hole, and a sub-frame gap ramps", () => {
  const near = (sourceGap: number, timelineGap: number) =>
    timelineAudio(
      plan([
        [0, 1000, 410],
        [410 + timelineGap, 1410 + sourceGap, 390],
      ]),
      audible,
    ).parts;
  // 410 ms on a 40 ms grid: the right clip starts at 440 ms, 30 ms into its source range.
  const split = near(0, 0);
  assert.deepEqual(
    split.map((p) => [p.sourceStart, p.outputStart, p.samples, p.rampIn, p.rampOut]),
    [
      [48000, 0, 21120, false, false],
      [69120, 21120, 17280, false, false],
    ],
  );
  // The picture has no gap in either case, but the sound would jump.
  for (const parts of [near(10, 0), near(0, 10)])
    assert.deepEqual([parts[0]!.rampOut, parts[1]!.rampIn], [true, true]);
});

test("properties: neighbouring parts share a sample position or ramp, at any rational rate", () => {
  let continuous = 0;
  for (const [numerator, denominator] of [
    ["2997", "100"],
    ["359", "12"],
    ["30000", "1001"],
    ["19", "1"],
    ["47", "1"],
    ["1001", "37"],
  ] as const)
    for (let first = 173; first < 900; first += 61) {
      // Four clips in milliseconds: two splits off the grid and one removal between them.
      const parts = timelineAudio(
        plan(
          [
            [0, 0, first],
            [first, first, 333],
            [first + 333, first + 1000, 777],
            [first + 1110, first + 1777, 500],
          ],
          (p) => (p.props.timeline.composition.frameRate = { numerator, denominator }),
        ),
        audible,
      ).parts;
      assert.equal(parts.length, 4);
      for (let i = 1; i < parts.length; i++) {
        const [left, right] = [parts[i - 1]!, parts[i]!];
        assert.equal(left.rampOut, right.rampIn);
        if (right.rampIn) continue;
        continuous++;
        assert.equal(left.outputStart + left.samples, right.outputStart);
        assert.equal(left.sourceStart + left.samples, right.sourceStart);
      }
      // Counting from the first part does not drift away from the clip's own position.
      assert.ok(Math.abs(parts[1]!.sourceStart - parts[1]!.outputStart) <= 1);
    }
  assert.equal(continuous, 6 * 12 * 2);
});

/** Puts a transition on the join after each of these clips. */
const joined =
  (sound: "crossfade" | "dip", durationUs: string, ...after: number[]) =>
  (p: Input) => {
    const track = p.props.timeline.tracks[0]!;
    track.transitions = after.map((i) => ({
      id: uuid(2000 + i),
      fromClipId: track.clips[i]!.id,
      toClipId: track.clips[i + 1]!.id,
      kind: "component" as const,
      durationUs,
      component: { name: "crossfade", version: "1.0.0", props: {} },
      sound,
    }));
  };
const edges = (parts: ReturnType<typeof timelineAudio>["parts"]) =>
  parts.map((p) => [p.rampIn, p.fadeIn, p.rampOut, p.fadeOut]);
const APART = [
  [0, 0, 1000],
  [1000, 5000, 1000],
  [2000, 9000, 1000],
] as const;

test("US-403: a crossfade blends both clips around the cut, for at most 100 ms on each side", () => {
  for (const [durationUs, side] of [
    ["500000", 4800],
    ["150000", 3600],
  ] as const) {
    const blend = (cut: number) => ({ start: cut - side, end: cut + side }),
      { samples, parts } = timelineAudio(
        plan(APART, joined("crossfade", durationUs, 0, 1)),
        audible,
      );
    assert.deepEqual(edges(parts), [
      [false, undefined, false, blend(48000)],
      [false, blend(48000), false, blend(96000)],
      [false, blend(96000), false, undefined],
    ]);
    // Nothing else changes: the clips keep their places and their own sound.
    const plain = timelineAudio(plan(APART), audible);
    assert.equal(samples, plain.samples);
    assert.deepEqual(
      parts.map(({ rampIn: _in, rampOut: _out, fadeIn: _fadeIn, fadeOut: _fadeOut, ...p }) => p),
      plain.parts.map(({ rampIn: _in, rampOut: _out, ...p }) => p),
    );
  }
});

test("US-403: a crossfade in one unbroken recording leaves it alone, and a dip does not", () => {
  const split = [
    [0, 0, 1000],
    [1000, 1000, 1000],
  ] as const;
  assert.deepEqual(
    timelineAudio(plan(split, joined("crossfade", "500000", 0)), audible),
    timelineAudio(plan(split), audible),
  );
  assert.deepEqual(edges(timelineAudio(plan(split, joined("dip", "500000", 0)), audible).parts), [
    [false, undefined, false, { start: 36000, end: 48000 }],
    [false, { start: 48000, end: 60000 }, false, undefined],
  ]);
});

test("US-403: a clip next to one without sound fades in its own half", () => {
  const change = (p: Input) => {
    joined("crossfade", "500000", 0, 1)(p);
    const { timeline } = p.props;
    timeline.sources.push({ ...timeline.sources[0]!, id: uuid(9) });
    timeline.tracks[0]!.clips[1]!.sourceId = uuid(9);
  };
  assert.deepEqual(edges(timelineAudio(plan(APART, change), audible).parts), [
    [false, undefined, false, { start: 36000, end: 48000 }],
    [false, { start: 96000, end: 108000 }, false, undefined],
  ]);
});

test("US-403 properties: the fades of a cut between two frames meet, inside the reach of both parts", () => {
  for (const [numerator, denominator] of [
    ["25", "1"],
    ["30000", "1001"],
    ["19", "1"],
    ["60", "1"],
  ] as const)
    for (let first = 413; first < 900; first += 61)
      for (const sound of ["crossfade", "dip"] as const) {
        const spans = [
            [0, 0, first],
            [first, first + 1000, 407],
            [first + 407, first + 3000, 450],
          ] as const,
          { samples, parts } = timelineAudio(
            plan(spans, (p) => {
              p.props.timeline.composition.frameRate = { numerator, denominator };
              // The longest that each of the three clips allows.
              joined(sound, "203500", 0, 1)(p);
            }),
            audible,
          );
        for (const [i, right] of parts.entries()) {
          const left = parts[i - 1];
          if (!left) continue;
          const [out, back] = [left.fadeOut!, right.fadeIn!],
            end = left.outputStart + left.samples;
          assert.deepEqual([left.rampOut, right.rampIn], [false, false]);
          assert.ok(out.end >= end && out.end <= Math.min(samples, end + left.samples));
          assert.ok(back.start >= Math.max(0, right.outputStart - right.samples));
          assert.ok(back.start <= right.outputStart && back.end > right.outputStart);
          if (sound === "crossfade") assert.deepEqual(out, back);
          else assert.deepEqual([out.end, back.start], [end, right.outputStart]);
          // A part has all of its own level somewhere between its two fades.
          if (left.fadeIn) assert.ok(left.fadeIn.end <= out.start);
        }
      }
});
