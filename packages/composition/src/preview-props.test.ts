import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineSnapshot } from "@editagent/domain";
import { previewCompositionProps, previewSources } from "./index.js";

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
  assert.deepEqual(previewSources(timeline()), [id(3)]);
});

test("the preview is silent and names every asset by its source id", () => {
  const props = previewCompositionProps(timeline());
  assert.deepEqual(
    props.plan.clips.map((mapped) => mapped.clip.id),
    [id(20)],
  );
  assert.deepEqual(props.assets[0], {
    sourceId: id(3),
    kind: "video",
    name: id(3),
    audioPresent: false,
    proxy: { name: id(3) },
  });
  assert.ok(props.assets.every((asset) => !asset.audioPresent && asset.name === asset.sourceId));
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
