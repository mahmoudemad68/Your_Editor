import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineSnapshot } from "@editagent/domain";
import { previewCompositionProps, previewFontIds, previewSources } from "./index.js";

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
