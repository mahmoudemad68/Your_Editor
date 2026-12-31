import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineSnapshot } from "@editagent/domain";
import {
  previewCompositionProps,
  previewFontIds,
  previewSources,
  sourceStartFrame,
  mapTimeline,
  type TimelineInput,
} from "./index.js";
import { previewTextFaces } from "./application/preview-text-faces.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
type Clip = TimelineSnapshot["tracks"][number]["clips"][number];

function timeline(): TimelineSnapshot {
  const clip = (n: number, track: number, source: number, kind: Clip["kind"]): Clip => ({
    id: id(n),
    trackId: id(track),
    kind,
    inPoint: "0",
    outPoint: "1000000",
    timelineStartUs: "0",
    sourceId: id(source),
    text: null,
    componentId: null,
    opacity: 1,
    volumeDb: 0,
    effects: [],
  });
  return {
    id: id(1),
    projectId: id(2),
    createdAt: "0",
    composition: {
      width: 640,
      height: 360,
      frameRate: { numerator: "30000", denominator: "1001" },
      durationUs: "1001000",
    },
    sources: [
      { id: id(3), kind: "video", durationUs: "2000000" },
      { id: id(4), kind: "audio", durationUs: "2000000" },
      { id: id(5), kind: "image", durationUs: "2000000" },
      { id: id(6), kind: "video", durationUs: "2000000" },
    ],
    tracks: [
      {
        id: id(10),
        timelineId: id(1),
        kind: "video",
        clips: [clip(20, 10, 3, "video")],
        transitions: [],
      },
      {
        id: id(11),
        timelineId: id(1),
        kind: "audio",
        clips: [clip(21, 11, 4, "audio")],
        transitions: [],
      },
    ],
  };
}

test("the preview asks only for the pictures its timeline uses", () => {
  assert.deepEqual(previewSources(timeline()), [{ id: id(3), kind: "video" }]);
  const still = timeline();
  still.tracks[0]!.clips[0]!.sourceId = id(5);
  assert.deepEqual(previewSources(still), [{ id: id(5), kind: "image" }]);
});

/** What a browser shows: it cuts the time to whole microseconds and never rounds up. */
const browserFrame = (seconds: number, start: (frame: number) => number) => {
  const time = Math.floor(seconds * 1e6);
  let shown = 0;
  while (Math.round(start(shown + 1) * 1e6) <= time) shown += 1;
  return shown;
};

test("every frame after a trim to a frame boundary reads that source frame", () => {
  const rate = { numerator: 30, denominator: 1 };
  for (const [offsetUs, first] of [
    [0, 0],
    [666667, 20],
    [1833333, 55],
  ] as const) {
    const start = sourceStartFrame({ sourceOffsetFrames: (offsetUs * 30) / 1e6 }, 0, rate);
    for (let frame = 0; frame < 90; frame += 1)
      assert.equal(
        browserFrame((start + frame) / 30, (n) => n / 30),
        first + frame,
      );
  }
  // A position between two boundaries still shows the frame that contains it.
  assert.equal(
    browserFrame(sourceStartFrame({ sourceOffsetFrames: 20.9 }, 0, rate) / 30, (n) => n / 30),
    20,
  );
});

test("a 30 fps proxy shows the source frame that the render shows, at every pair of rates", () => {
  const rates = [
    [24, 1],
    [24000, 1001],
    [25, 1],
    [30000, 1001],
    [30, 1],
  ] as const;
  for (const [numerator, denominator] of [...rates, [60, 1] as const])
    for (const [sourceNumerator, sourceDenominator] of rates) {
      const rate = { numerator, denominator },
        fps = numerator / denominator,
        sourceFps = sourceNumerator / sourceDenominator,
        proxy = {
          name: "proxy",
          sourceFrameRate: { numerator: sourceNumerator, denominator: sourceDenominator },
        };
      // FFmpeg's `fps=30:round=near` puts source frame `n` on this proxy frame.
      const proxyStart = (n: number) => Math.round((n * 30) / sourceFps + 1e-9) / 30;
      for (const offset of [0, 7, 7.4])
        for (let frame = 0; frame < 600; frame += 1) {
          const clip = { sourceOffsetFrames: offset },
            at = sourceStartFrame(clip, frame, rate, proxy) + frame,
            render = sourceStartFrame(clip, frame, rate) + frame;
          assert.ok(at >= 0);
          assert.equal(
            browserFrame(at / fps, proxyStart),
            Math.floor((render / fps) * sourceFps),
            `${sourceFps} in ${fps}, frame ${frame}`,
          );
        }
    }
});

test("the preview is silent and names every asset by its source id", () => {
  const props = previewCompositionProps(timeline());
  assert.equal(props.audioMix, null);
  assert.deepEqual(props.assets[0], {
    sourceId: id(3),
    kind: "video",
    name: id(3),
    proxy: { name: id(3) },
  });
  assert.ok(props.assets.every((asset) => asset.name === asset.sourceId));
  assert.deepEqual(
    [props.width, props.height, props.durationInFrames, props.fps],
    [640, 360, 30, 30000 / 1001],
  );
});

test("a timeline the renderer refuses has no preview", () => {
  const invalid = timeline();
  invalid.tracks[0]!.clips[0]!.sourceId = id(99);
  assert.throws(() => previewCompositionProps(invalid));
});

/** The timeline with one caption, and a font for captions and one for a role that draws nothing. */
function captioned(text: string): TimelineSnapshot {
  const value = timeline(),
    video = value.tracks[0]!.clips[0]!;
  value.tracks.push({
    id: id(12),
    timelineId: id(1),
    kind: "caption",
    clips: [{ ...video, id: id(22), trackId: id(12), kind: "caption", sourceId: null, text }],
    transitions: [],
  });
  value.fontRolesV1 = { captions: id(30), titles: id(31) };
  return value;
}

test("only fonts chosen for drawn text are needed", () => {
  assert.deepEqual(previewFontIds(timeline()), []);
  assert.deepEqual(previewCompositionProps(timeline()).textFaces, { captions: [], titles: [] });
  assert.deepEqual(previewFontIds(captioned("Hello")), [id(30)]);
});

test("a script that the chosen font does not support comes from a fallback font", () => {
  const fonts = [
    { id: "inter", scripts: ["Latn", "Cyrl"] },
    { id: "noto-sans-arabic", scripts: ["Arab"] },
    { id: id(30), scripts: ["Latn"] },
  ];
  const faces = (text: string) => previewCompositionProps(captioned(text), fonts).textFaces;
  const chosen = { name: id(30), unicodeRange: "U+0-10FFFF" };
  assert.deepEqual(faces("Hello, 2026"), { captions: [chosen], titles: [] });
  assert.deepEqual(faces("Hi \u0628 \u0416"), {
    captions: [
      { name: "noto-sans-arabic", unicodeRange: "U+628,U+FB50-FDFF,U+FE70-FEFF" },
      { name: "inter", unicodeRange: "U+416" },
      chosen,
    ],
    titles: [],
  });
  assert.throws(() => previewCompositionProps(captioned("Hello"), []));
});

/** The timeline with one title component. */
function withComponent(): TimelineSnapshot {
  const value = timeline(),
    video = value.tracks[0]!.clips[0]!;
  value.tracks.push({
    id: id(13),
    timelineId: id(1),
    kind: "graphics",
    clips: [
      {
        ...{ ...video, id: id(23), trackId: id(13), kind: "graphics" },
        ...{ sourceId: null, componentId: id(40) },
      },
    ],
    transitions: [],
  });
  const props = { text: "Hello", color: "#ffffff", background: "#000000", fontSize: 40 };
  value.componentsV1 = [{ id: id(40), name: "title", version: "1.0.0", props }];
  return value;
}

test("US-401: a saved component is drawn from the registry, with its text in the title font", () => {
  const value = withComponent();
  const { plan } = previewCompositionProps(value);
  assert.deepEqual(plan.components, [{ ...value.componentsV1![0]!, texts: ["Hello"], fonts: [] }]);
  assert.deepEqual(previewFontIds(value), []);
  value.fontRolesV1 = { titles: "cairo" };
  assert.deepEqual(previewFontIds(value), ["cairo"]);
  // A timeline without components has the plan that it had before.
  assert.ok(!("components" in previewCompositionProps(timeline()).plan));
});

test("US-401: the preview uses the fonts of a component, in their order", () => {
  const value = withComponent();
  const input = {
    compositionId: "TimelineV1",
    props: { timeline: value, components: [] },
  } as unknown as TimelineInput;
  const fonts = [
    { id: "montserrat", scripts: ["Latn"] },
    { id: "cairo", scripts: ["Arab", "Latn"] },
    { id: "inter", scripts: ["Latn"] },
  ];
  const own = (text: string) => {
    // No built-in component asks for a font yet, so the plan gets the one of another manifest.
    const plan = mapTimeline(input),
      [component] = plan.components!;
    plan.components = [{ ...component!, texts: [text], fonts: ["montserrat", "cairo"] }];
    return previewTextFaces(input, plan, fonts).components!["title@1.0.0"];
  };
  const chosen = { name: "montserrat", unicodeRange: "U+0-10FFFF" };
  assert.deepEqual(own("Hello"), [chosen]);
  // The second font of the component comes before the general fallback fonts.
  assert.deepEqual(own("Hi \u0628"), [
    { name: "cairo", unicodeRange: "U+628,U+FB50-FDFF,U+FE70-FEFF" },
    chosen,
  ]);
});
