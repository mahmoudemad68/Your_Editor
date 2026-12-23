import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ReframeTimeline,
  Timeline,
  applyCommand,
  frameTime,
  parseSubjectTrack,
  planReframe,
  type ReframeAspect,
} from "@editagent/domain";
import type { RenderArtifact, TimelineInput } from "../application/ports.js";
import { pictureLayout } from "../application/picture-layout.js";
import { outputTiming } from "../application/render-profile.js";
import {
  SelectingRenderStrategy,
  UnsupportedRenderFeatureError,
  renderEngine,
} from "../application/strategy-selection.js";
import {
  compositionTiming,
  mapTimeline,
  type TimelinePlan,
} from "../application/timeline-mapping.js";
import { parseRenderInput, TimelineRenderContractError } from "./contract.js";
import { renderFfmpegCut } from "./ffmpeg-render.js";
import { timelineFixture } from "./timeline-mapping.test.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const HD = { width: 1920, height: 1080 };
/** Left edge of a subject that crosses a 1920x1080 source, at source frame n of 90. */
const left = (n: number) => 200 + n * 9;
/** The fixture's two one-second cuts of one 16:9 source, reframed as the tool would do it. */
function reframed(
  aspect: ReframeAspect = "9:16",
  options: { tracked?: boolean; noSubject?: "center" | "blur" } = {},
): TimelineInput {
  const input = timelineFixture();
  Object.assign(input.props.timeline.composition, HD);
  Object.assign(input.props.timeline.tracks[0]!.clips[1]!, {
    inPoint: "1500000",
    outPoint: "2500000",
  });
  const timeline = Timeline.restore(input.props.timeline),
    rate = timeline.composition.frameRate;
  const track = parseSubjectTrack({
    schemaVersion: "1.0.0",
    assetId: id(4),
    sourceSha256: "a".repeat(64),
    sourceDurationUs: "3000000",
    ...HD,
    producer: { name: "synthetic", version: "1.0.0" },
    segments: [
      {
        startUs: "0",
        endUs: "3000000",
        observations: Array.from({ length: 90 }, (_, n) => ({
          atUs: String(frameTime(BigInt(n), rate)),
          x: left(n),
          y: 300,
          width: 220,
          height: 280,
          confidence: 0.9,
        })),
      },
    ],
  });
  const command = ReframeTimeline(id(50), timeline.id, {
    aspect,
    clips: timeline.tracks[0]!.clips.map((clip, i) => ({
      clipId: clip.id,
      effectId: id(60 + i),
      reframe: planReframe({
        track: options.tracked === false ? null : track,
        inPoint: clip.inPoint,
        outPoint: clip.outPoint,
        aspect,
        frameRate: rate,
        noSubject: options.noSubject ?? "center",
      }),
    })),
  });
  input.props.timeline = applyCommand(timeline, command).timeline.toSnapshot();
  return input;
}
const layoutAt = (plan: TimelinePlan, index: number, frame: number) => {
  const m = plan.clips[index]!;
  return pictureLayout(m.reframe!, m, frame, plan.timing.frameRate);
};
const layouts = (input: TimelineInput) => {
  const plan = mapTimeline(input);
  return plan.clips.flatMap((m, index) =>
    Array.from({ length: m.durationInFrames }, (_, frame) => ({
      sourceFrame: Math.round(m.sourceOffsetFrames) + frame,
      layout: layoutAt(plan, index, frame),
    })),
  );
};

test("US-310: a reframed 16:9 timeline is a valid job with the exact target size", () => {
  for (const [aspect, final, preview] of [
    ["9:16", [1080, 1920], [540, 960]],
    ["1:1", [1080, 1080], [540, 540]],
    ["16:9", [1920, 1080], [960, 540]],
  ] as const) {
    const input = reframed(aspect);
    assert.deepEqual(parseRenderInput(JSON.parse(JSON.stringify(input))), input);
    for (const [profile, size] of [
      ["final", final],
      ["preview", preview],
    ] as const) {
      const { width, height } = outputTiming({ ...input, profile });
      assert.deepEqual([width, height], size, `${aspect} ${profile}`);
    }
    assert.equal(compositionTiming(input).durationInFrames, 60);
  }
});

test("US-310: composition props place the picture so that the subject stays visible", () => {
  const frames = layouts(reframed());
  assert.equal(frames.length, 60);
  assert.deepEqual([frames[0]!.sourceFrame, frames[30]!.sourceFrame], [0, 45]);
  let inside = 0;
  for (const { sourceFrame, layout } of frames) {
    const { box, objectFit, backdrop } = layout;
    assert.deepEqual([objectFit, backdrop], ["fill", false]);
    assert.deepEqual([box.top, box.height], ["0%", "100%"]);
    // The box keeps the shape of the source: 1080x1920 output of a full-height crop.
    const width = (parseFloat(box.width) / 100) * 1080,
      offset = (parseFloat(box.left) / 100) * 1080;
    assert.ok(Math.abs(width / 1920 - 16 / 9) < 1e-9);
    // No empty border on either side.
    assert.ok(offset <= 0 && offset + width >= 1080 - 1e-6);
    const from = offset + (left(sourceFrame) / 1920) * width,
      to = from + (220 / 1920) * width;
    if (from >= 0 && to <= 1080) inside++;
  }
  assert.ok(inside / frames.length >= 0.95, `${inside} of ${frames.length}`);
});

test("US-310: frames without a subject fill the frame or sit on a blurred copy", () => {
  const full = { left: "0%", top: "0%", width: "100%", height: "100%" };
  for (const { layout } of layouts(reframed("9:16", { tracked: false })))
    assert.deepEqual(layout, { box: full, objectFit: "cover", backdrop: false });
  for (const { layout } of layouts(reframed("9:16", { tracked: false, noSubject: "blur" })))
    assert.deepEqual(layout, { box: full, objectFit: "contain", backdrop: true });
});

test("US-310: clips without a path keep their props", () => {
  assert.ok(mapTimeline(timelineFixture()).clips.every((m) => !("reframe" in m)));
});

test("US-310: a layout change lands on its canonical frame at every supported rate", () => {
  for (const [numerator, denominator] of [
    [24n, 1n],
    [25n, 1n],
    [30000n, 1001n],
    [30n, 1n],
    [60n, 1n],
  ] as const) {
    const rate = { numerator, denominator };
    // The second clip starts between two frames, and its in-point is not a frame time either.
    for (const [index, start, inPoint] of [
      [0, 0n, 0n],
      [1, 1010011n, 1234567n],
    ] as const) {
      const input = timelineFixture(),
        { composition, tracks } = input.props.timeline,
        clip = tracks[0]!.clips[index]!;
      Object.assign(composition, {
        width: 1080,
        height: 1920,
        durationUs: "2010011",
        frameRate: { numerator: String(numerator), denominator: String(denominator) },
      });
      tracks[0]!.transitions = [];
      tracks[0]!.clips[1]!.timelineStartUs = "1010011";
      const outPoint = inPoint + 1000000n;
      Object.assign(clip, { inPoint: String(inPoint), outPoint: String(outPoint) });
      const { from, durationInFrames } = mapTimeline(input).clips[index]!;
      for (let changed = 1; changed < durationInFrames; changed++) {
        const at = inPoint + frameTime(BigInt(from + changed), rate) - start;
        // A change at the time of a frame shows on that frame, and one microsecond later on the next.
        for (const [change, first] of [
          [at, changed],
          [at + 1n, changed + 1],
        ] as const) {
          if (change >= outPoint) continue;
          clip.effects = [
            {
              id: id(60),
              clipId: clip.id,
              kind: "reframe",
              value: {
                schemaVersion: "1.0.0",
                aspect: "9:16",
                segments: [
                  { startUs: String(inPoint), endUs: String(change), layout: "center" },
                  { startUs: String(change), endUs: String(outPoint), layout: "blur" },
                ].map((s) => ({ ...s, layout: s.layout as "center" | "blur", keyframes: [] })),
              },
            },
          ];
          const plan = mapTimeline(input),
            blurred = Array.from(
              { length: durationInFrames },
              (_, frame) => layoutAt(plan, index, frame).backdrop,
            ).indexOf(true);
          assert.equal(
            blurred,
            first < durationInFrames ? first : -1,
            `${numerator}/${denominator} clip ${index} change ${change}`,
          );
        }
      }
    }
  }
});

test("US-310: a tampered path is rejected before a browser starts", () => {
  for (const change of [
    (t: TimelineInput["props"]["timeline"]) => (t.composition.width = 1920),
    (t: TimelineInput["props"]["timeline"]) => (t.tracks[0]!.clips[0]!.outPoint = "1100000"),
  ]) {
    const input = reframed();
    change(input.props.timeline);
    assert.throws(() => parseRenderInput(input), TimelineRenderContractError);
  }
  for (const value of [
    { url: "file:///etc/passwd" },
    { segments: [] },
    { source: { width: 1e9, height: 2 } },
  ]) {
    const input = reframed(),
      effect = input.props.timeline.tracks[0]!.clips[0]!.effects[0]!;
    Object.assign(effect.value, value);
    assert.throws(() => parseRenderInput(input), /render contract/);
  }
});

test("US-310: FFmpeg refuses a crop path with a typed error and the selector uses Remotion", async () => {
  const input = reframed(),
    signal = new AbortController().signal;
  assert.equal(renderEngine(input), "remotion");
  assert.equal(renderEngine(timelineFixture()), "ffmpeg");
  await assert.rejects(
    renderFfmpegCut(input, [], "/nonexistent", signal, () => {}),
    (error: unknown) =>
      error instanceof UnsupportedRenderFeatureError && error.feature === "reframe",
  );
  const used: string[] = [];
  const strategy = (name: string) => ({
    render: async () => {
      used.push(name);
      return {} as RenderArtifact;
    },
    discard: async () => {},
  });
  await new SelectingRenderStrategy(strategy("ffmpeg"), strategy("remotion")).render(
    input,
    input.props.timeline.projectId,
    "unused",
    signal,
    () => {},
  );
  assert.deepEqual(used, ["remotion"]);
});
