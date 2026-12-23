import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CAPTION_STYLE, editorPresentation } from "@editagent/domain";
import {
  previewCompositionProps,
  timelineCompositionProps,
  type TimelineCompositionProps,
  type TimelineInput,
} from "@editagent/composition";
import { outputTiming } from "../application/render-profile.js";
import { parseRenderInput } from "./contract.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;

/** Two touching clips with a dissolve, timed captions, and an audio track. */
function savedTimeline(): TimelineInput["props"]["timeline"] {
  const clip = (n: number, track: number, start: string, inPoint: string, source: number) => ({
    id: id(n),
    trackId: id(track),
    kind: source === 4 ? ("video" as const) : ("audio" as const),
    inPoint,
    outPoint: String(BigInt(inPoint) + 2000000n),
    timelineStartUs: start,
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
      width: 1920,
      height: 1080,
      frameRate: { numerator: "25", denominator: "1" },
      durationUs: "4000000",
    },
    sources: [
      { id: id(4), kind: "video", durationUs: "8000000" },
      { id: id(5), kind: "audio", durationUs: "8000000" },
    ],
    tracks: [
      {
        id: id(3),
        timelineId: id(1),
        kind: "video",
        clips: [clip(6, 3, "0", "0", 4), clip(7, 3, "2000000", "5000000", 4)],
        transitions: [
          {
            id: id(8),
            fromClipId: id(6),
            toClipId: id(7),
            kind: "dissolve",
            durationUs: "200000",
          },
        ],
      },
      {
        id: id(9),
        timelineId: id(1),
        kind: "audio",
        clips: [clip(10, 9, "0", "0", 5)],
        transitions: [],
      },
    ],
    captionsV1: [
      {
        schemaVersion: "1.0.0",
        id: id(20),
        createdBy: id(21),
        assetId: id(4),
        sourceSha256: "b".repeat(64),
        sourceDurationUs: "8000000",
        evidence: { kind: "human-timed", documentSha256: "c".repeat(64), version: "1.0.0" },
        style: { ...DEFAULT_CAPTION_STYLE },
        rules: {
          maxCharacters: 32,
          maxLines: 2,
          maxCharactersPerSecond: 24,
          minDurationUs: "500000",
        },
        blocks: [
          {
            startUs: "200000",
            endUs: "1400000",
            lines: [
              [
                { text: "مرحبا", startUs: "200000", endUs: "700000", confidence: 0.9 },
                { text: "hello", startUs: "700000", endUs: "1400000", confidence: 0.9 },
              ],
            ],
          },
        ],
      },
    ],
  };
}

/** What the render child passes to Remotion for a Job of this timeline. */
function renderProps(
  timeline: TimelineInput["props"]["timeline"],
  profile?: "preview" | "final",
): TimelineCompositionProps {
  const input = parseRenderInput({
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    correlationId: "preview-parity",
    ...(profile ? { profile } : {}),
    props: { timeline, ...editorPresentation() },
  });
  assert.equal(input.compositionId, "TimelineV1");
  return timelineCompositionProps(
    input as TimelineInput,
    timeline.sources.map(({ id: sourceId, kind }) => ({
      sourceId,
      kind,
      name: `${sourceId}.original`,
      audioPresent: true,
      ...(profile === "preview" && kind === "video"
        ? { proxy: { name: `${sourceId}.proxy` } }
        : {}),
    })),
    outputTiming(input),
  );
}

for (const profile of [undefined, "final", "preview"] as const)
  test(`the preview draws what a ${profile ?? "default"} render of the same timeline draws`, () => {
    const timeline = savedTimeline();
    // The API returns the saved timeline as JSON.
    const { assets, width, height, ...preview } = previewCompositionProps(
      JSON.parse(JSON.stringify(timeline)) as typeof timeline,
    );
    const {
      assets: rendered,
      width: _outputWidth,
      height: _outputHeight,
      ...render
    } = renderProps(timeline, profile);
    // The picture is the same; only sound, media locations and the encoded size differ.
    assert.deepEqual(preview, {
      ...render,
      plan: {
        ...render.plan,
        clips: render.plan.clips.filter((mapped) => mapped.clip.kind !== "audio"),
      },
    });
    assert.equal(preview.plan.clips[0]!.holdFrames, 5);
    assert.ok(preview.plan.captionsV1?.length);
    assert.deepEqual([width, height], [render.plan.timing.width, render.plan.timing.height]);
    assert.deepEqual(
      assets.map(({ sourceId, kind }) => [sourceId, kind]),
      rendered.map(({ sourceId, kind }) => [sourceId, kind]),
    );
  });
