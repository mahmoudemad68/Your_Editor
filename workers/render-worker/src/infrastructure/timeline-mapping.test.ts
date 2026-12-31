import assert from "node:assert/strict";
import { test } from "node:test";
import {
  frameTime,
  frameRate,
  DEFAULT_CAPTION_STYLE,
  CaptionReadabilityError,
} from "@editagent/domain";
import {
  firstFrameAt,
  mapTimeline,
  TimelineMappingError,
  type MappedClip,
} from "@editagent/composition";
import type { TimelineInput } from "../application/ports.js";
import { parseRenderInput, TimelineRenderContractError } from "./contract.js";
const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
/** Synthetic native intervals reproduce the trim/readability conflict, not ASR accuracy. */
function trimmedCaptionFixture(): TimelineInput {
  const input = timelineFixture(),
    t = input.props.timeline,
    track = t.tracks[0]!;
  t.composition = {
    width: 640,
    height: 360,
    frameRate: { numerator: "25", denominator: "1" },
    durationUs: "16000000",
  };
  t.sources[0]!.durationUs = "16000000";
  track.clips[0]!.outPoint = "6000000";
  track.clips[1]!.inPoint = "6000000";
  track.clips[1]!.outPoint = "12000000";
  track.clips[1]!.timelineStartUs = "6000000";
  t.captionsV1 = [
    {
      schemaVersion: "1.0.0",
      id: id(20),
      createdBy: id(21),
      assetId: id(4),
      sourceSha256: "b".repeat(64),
      sourceDurationUs: "16000000",
      evidence: { kind: "human-timed", documentSha256: "c".repeat(64), version: "1.0.0" },
      style: { ...DEFAULT_CAPTION_STYLE, fontSize: 14 },
      rules: {
        maxCharacters: 32,
        maxLines: 2,
        maxCharactersPerSecond: 24,
        minDurationUs: "500000",
      },
      blocks: [
        {
          startUs: "5800000",
          endUs: "6300000",
          lines: [[{ text: "crossing", startUs: "5800000", endUs: "6200000", confidence: 0.8 }]],
        },
        {
          startUs: "11800000",
          endUs: "12300000",
          lines: [[{ text: "tail", startUs: "11800000", endUs: "11950000", confidence: null }]],
        },
      ],
    },
  ];
  return input;
}
test("trim/split/reload render preserves native words across cuts and reflows a short retained tail", () => {
  const input = JSON.parse(JSON.stringify(trimmedCaptionFixture())) as TimelineInput;
  assert.deepEqual(parseRenderInput(input), input);
  const mapped = mapTimeline(input),
    words = mapped.captionsV1!.flatMap((c) => c.lines.flat());
  assert.deepEqual(
    words,
    input.props.timeline.captionsV1![0]!.blocks.flatMap((b) => b.lines.flat()),
  );
  assert.ok(
    mapped.captionsV1!.every(
      (c) => BigInt(c.endUs) <= 12000000n && BigInt(c.endUs) - BigInt(c.startUs) >= 500000n,
    ),
  );
  assert.deepEqual(mapTimeline(input), mapped);
});
test("impossible retained window preserves typed caption cause behind sanitized permanent error", () => {
  const input = trimmedCaptionFixture(),
    track = input.props.timeline.tracks[0]!;
  track.clips = [
    { ...track.clips[0]!, inPoint: "11800000", outPoint: "12000000", timelineStartUs: "0" },
  ];
  track.transitions = [];
  assert.throws(
    () => parseRenderInput(input),
    (error: unknown) => {
      assert.ok(error instanceof TimelineRenderContractError);
      assert.equal(error.message, "Invalid timeline render contract.");
      assert.equal(error.permanent, true);
      assert.ok(error.cause instanceof TimelineMappingError);
      assert.equal(error.cause.stage, "caption_projection");
      assert.ok(error.cause.cause instanceof CaptionReadabilityError);
      assert.equal(error.cause.cause.reason, "min_duration");
      assert.equal(Object.keys(error).includes("cause"), false);
      assert.equal(JSON.stringify(error).includes("crossing"), false);
      return true;
    },
  );
});
test("reflow does not admit foreign caption bindings, stale durations or invalid native intervals", () => {
  for (const mutation of [
    "foreign_asset",
    "stale_duration",
    "invalid_word",
    "invalid_range",
  ] as const) {
    const input = trimmedCaptionFixture(),
      caption = input.props.timeline.captionsV1![0]!;
    if (mutation === "foreign_asset") caption.assetId = id(99);
    if (mutation === "stale_duration") caption.sourceDurationUs = "17000000";
    if (mutation === "invalid_word") caption.blocks[0]!.lines[0]![0]!.endUs = "5800000";
    if (mutation === "invalid_range")
      input.props.timeline.tracks[0]!.clips[1]!.outPoint = "17000000";
    assert.throws(
      () => parseRenderInput(input),
      (error: unknown) => {
        assert.ok(error instanceof TimelineRenderContractError);
        assert.ok(error.cause instanceof TimelineMappingError);
        assert.equal(error.cause.stage, "canonical_timeline");
        assert.equal(error.message, "Invalid timeline render contract.");
        assert.equal(JSON.stringify(error).includes(id(99)), false);
        return true;
      },
    );
  }
});
export function timelineFixture(): TimelineInput {
  const clip = (
    n: number,
    start: string,
    end: string,
    kind: "video" | "caption" | "graphics" = "video",
  ) => ({
    id: id(n),
    trackId: id(3),
    kind,
    inPoint: "0",
    outPoint: end,
    timelineStartUs: start,
    sourceId: kind === "video" ? id(4) : null,
    text: kind === "caption" ? "مرحبا 👋" : null,
    componentId: kind === "graphics" ? id(9) : null,
    opacity: 1,
    volumeDb: 0,
    effects: [],
  });
  return {
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    correlationId: "timeline-test",
    props: {
      background: "#000000",
      captionStyle: { color: "#ffffff", background: "#000000", fontSize: 24, direction: "auto" },
      components: [],
      timeline: {
        id: id(1),
        projectId: id(2),
        createdAt: "0",
        composition: {
          width: 320,
          height: 180,
          frameRate: { numerator: "30", denominator: "1" },
          durationUs: "2000000",
        },
        sources: [{ id: id(4), kind: "video", durationUs: "3000000" }],
        tracks: [
          {
            id: id(3),
            timelineId: id(1),
            kind: "video",
            clips: [clip(5, "0", "1000000"), clip(6, "1000000", "1000000")],
            transitions: [
              { id: id(7), fromClipId: id(5), toClipId: id(6), kind: "cut", durationUs: "0" },
            ],
          },
        ],
      },
    },
  };
}
test("absolute rounded clock inverts domain frame timestamps at integer and fractional rates without drift", () => {
  for (const r of [frameRate(30n, 1n), frameRate(24n, 1n), frameRate(30000n, 1001n)])
    for (let n = 0n; n <= 100000n; n += 137n) {
      const t = frameTime(n, r);
      assert.equal(firstFrameAt(t, r), Number(n));
      if (t > 0n) assert.equal(firstFrameAt(t - 1n, r), Number(n));
      assert.equal(firstFrameAt(t + 1n, r), Number(n + 1n));
    }
  assert.equal(firstFrameAt(66667n, frameRate(30n, 1n)), 2);
});
test("cut maps half-open touching clips and source offsets exactly", () => {
  const p = timelineFixture();
  assert.deepEqual(parseRenderInput(p), p);
  p.props.timeline.tracks[0]!.clips[1]!.inPoint = "1000000";
  p.props.timeline.tracks[0]!.clips[1]!.outPoint = "2000000";
  const mapped = mapTimeline(p);
  assert.equal(mapped.timing.durationInFrames, 60);
  assert.deepEqual(
    mapped.clips.map((c) => [c.from, c.durationInFrames, c.sourceOffsetFrames]),
    [
      [0, 30, 0],
      [30, 30, 30],
    ],
  );
});
test("dissolve holds outgoing visual only and fades incoming without shifting source timing", () => {
  const p = timelineFixture();
  const t = p.props.timeline.tracks[0]!.transitions[0]!;
  t.kind = "dissolve";
  t.durationUs = "200000";
  const m = mapTimeline(p);
  assert.equal(m.clips[0]!.holdFrames, 6);
  assert.equal(m.clips[1]!.fadeInFrames, 6);
  assert.equal(m.clips[1]!.from, 30);
});
test("US-403: a transition takes whole frames of both clips and moves neither of them", () => {
  // The cut at one second lies between two frames at 29.97 and 12.5 fps.
  for (const [numerator, denominator, durationUs, from, frames] of [
    ["30", "1", "400000", 24, 12],
    ["25", "1", "500000", 19, 13],
    ["30000", "1001", "500000", 23, 15],
    ["25", "2", "500000", 10, 6],
    // Too short for a frame of its own: a plain cut.
    ["30", "1", "2", 30, 1],
    ["30000", "1001", "2", 30, 0],
  ] as const) {
    const p = timelineFixture(),
      plain = timelineFixture();
    for (const { props } of [p, plain])
      props.timeline.composition.frameRate = { numerator, denominator };
    const track = p.props.timeline.tracks[0]!,
      id = track.transitions[0]!.id;
    track.transitions[0] = {
      id,
      fromClipId: track.clips[0]!.id,
      toClipId: track.clips[1]!.id,
      kind: "component",
      durationUs,
      component: { name: "crossfade", version: "1.0.0", props: {} },
      sound: "dip",
    };
    assert.deepEqual(parseRenderInput(p), p);
    const mapped = mapTimeline(p),
      [first, second] = mapped.clips as [MappedClip, MappedClip];
    assert.deepEqual(mapped.transitions, [
      {
        ...{ id, fromClipId: first.clip.id, toClipId: second.clip.id },
        ...{ from, durationInFrames: frames, cutUs: "1000000", durationUs, sound: "dip" },
      },
    ]);
    // AC1: it never leaves the two clips, and the cut lies in it.
    assert.ok(from >= first.from && from + frames <= second.from + second.durationInFrames);
    if (frames > 1) assert.ok(from < second.from && second.from < from + frames);
    assert.deepEqual(mapped.clips, mapTimeline(plain).clips);
    assert.deepEqual(
      mapped.components!.map((c) => [c.id, c.name]),
      [[id, "crossfade"]],
    );
  }
});
test("strict factory rejects unknown/missing/duplicate executable graphics and invalid captions before browser", () => {
  const p = timelineFixture(),
    track = p.props.timeline.tracks[0]!;
  track.transitions = [];
  track.kind = "graphics";
  track.clips = [{ ...track.clips[0]!, kind: "graphics", sourceId: null, componentId: id(9) }];
  assert.throws(() => parseRenderInput(p));
  p.props.components = [{ componentId: id(9), type: "solid-v1", props: { color: "#ffffff" } }];
  assert.doesNotThrow(() => parseRenderInput(p));
  for (const type of ["evil", "../../code", "file:///etc/passwd"])
    assert.throws(() =>
      parseRenderInput({
        ...p,
        props: { ...p.props, components: [{ ...p.props.components[0], type }] },
      }),
    );
  assert.throws(() =>
    parseRenderInput({
      ...p,
      props: { ...p.props, components: [...p.props.components, ...p.props.components] },
    }),
  );
  track.kind = "caption";
  track.clips[0] = { ...track.clips[0]!, kind: "caption", componentId: null, text: "مرحبا 👋" };
  assert.doesNotThrow(() => parseRenderInput(p));
  for (const text of ["\ud800", " ", "\udfff"])
    assert.throws(() =>
      parseRenderInput({
        ...p,
        props: {
          ...p.props,
          timeline: {
            ...p.props.timeline,
            tracks: [{ ...track, clips: [{ ...track.clips[0], text }] }],
          },
        },
      }),
    );
});
test("renderer rejects collapsed frames, illegal timelines, excessive assets and unsupported timing", () => {
  for (const mutate of [
    (p: TimelineInput) => {
      p.props.timeline.tracks[0]!.clips[0]!.outPoint = "1";
    },
    (p: TimelineInput) => {
      p.props.timeline.tracks[0]!.clips[1]!.timelineStartUs = "999999";
    },
    (p: TimelineInput) => {
      p.props.timeline.composition.frameRate = {
        numerator: "6000000000000",
        denominator: "200000000000",
      };
    },
    (p: TimelineInput) => {
      p.props.timeline.composition.width = 4098;
    },
  ]) {
    const p = timelineFixture();
    mutate(p);
    assert.throws(() => parseRenderInput(p));
  }
});
test("all canonical track kinds map independently with stable layer order and bounded gain/opacity", () => {
  const p = timelineFixture(),
    base = p.props.timeline.tracks[0]!.clips[0]!;
  p.props.components = [{ componentId: id(9), type: "solid-v1", props: { color: "#ffffff" } }];
  p.props.timeline.tracks = (["video", "overlay", "graphics", "caption", "audio"] as const).map(
    (kind, i) => ({
      id: id(10 + i),
      timelineId: p.props.timeline.id,
      kind,
      transitions: [],
      clips: [
        {
          ...base,
          id: id(20 + i),
          trackId: id(10 + i),
          kind,
          sourceId: ["video", "overlay", "audio"].includes(kind) ? base.sourceId : null,
          text: kind === "caption" ? "مرحبا" : null,
          componentId: kind === "graphics" ? id(9) : null,
          opacity: 0.5,
          volumeDb: 12,
          effects: [{ id: id(30 + i), clipId: id(20 + i), kind: "gain", value: 12 }],
        },
      ],
    }),
  );
  assert.doesNotThrow(() => parseRenderInput(p));
  const mapped = mapTimeline(p);
  assert.deepEqual(
    mapped.clips.map((c) => c.layer),
    [0, 1, 2, 3, 4],
  );
  assert.ok(mapped.clips.every((c) => c.opacity === 0.5 && c.volume === Math.pow(10, 12 / 20)));
});
