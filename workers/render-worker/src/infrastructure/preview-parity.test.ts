import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_CAPTION_STYLE, editorPresentation } from "@editagent/domain";
import { BUNDLED_FONTS, readBundledFont } from "@editagent/font-core";
import {
  mapTimeline,
  previewCompositionProps,
  previewFontIds,
  timelineCompositionProps,
  type TimelineCompositionProps,
  type TimelineInput,
} from "@editagent/composition";
import { outputTiming } from "../application/render-profile.js";
import { parseRenderInput } from "./contract.js";
import { planTextFaces } from "./text-faces.js";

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
    mapTimeline(input as TimelineInput),
    {
      assets: timeline.sources.map(({ id: sourceId, kind }) => ({
        sourceId,
        kind,
        name: `${sourceId}.original`,
        ...(profile === "preview" && kind === "video"
          ? { proxy: { name: `${sourceId}.proxy` } }
          : {}),
      })),
      audioMix: "mix.wav",
      textFaces: { captions: [], titles: [] },
    },
    outputTiming(input),
  );
}

for (const profile of [undefined, "final", "preview"] as const)
  test(`the preview draws what a ${profile ?? "default"} render of the same timeline draws`, () => {
    const timeline = savedTimeline();
    // The API returns the saved timeline as JSON.
    const { assets, audioMix, width, height, ...preview } = previewCompositionProps(
      JSON.parse(JSON.stringify(timeline)) as typeof timeline,
    );
    const {
      assets: rendered,
      audioMix: _mix,
      width: _outputWidth,
      height: _outputHeight,
      ...render
    } = renderProps(timeline, profile);
    // The picture is the same; only sound, media locations and the encoded size differ.
    assert.deepEqual(preview, render);
    assert.equal(audioMix, null);
    assert.equal(preview.plan.clips[0]!.holdFrames, 5);
    assert.ok(preview.plan.captionsV1?.length);
    assert.deepEqual([width, height], [render.plan.timing.width, render.plan.timing.height]);
    assert.deepEqual(
      assets.map(({ sourceId, kind }) => [sourceId, kind]),
      rendered.map(({ sourceId, kind }) => [sourceId, kind]),
    );
  });

test("US-403: the preview draws the transitions of a render", () => {
  const timeline = savedTimeline();
  timeline.tracks[0]!.transitions = [
    {
      ...{ id: id(8), fromClipId: id(6), toClipId: id(7), kind: "component", durationUs: "400000" },
      component: { name: "slide", version: "1.0.0", props: { direction: "up" } },
      sound: "crossfade",
    },
  ];
  const { plan } = previewCompositionProps(timeline);
  assert.deepEqual(plan, renderProps(timeline).plan);
  assert.deepEqual(
    plan.transitions!.map((t) => [t.id, t.from, t.durationInFrames]),
    [[id(8), 45, 10]],
  );
  assert.deepEqual(
    plan.components!.map((c) => c.id),
    [id(8)],
  );
});

test("the preview gives each character of a chosen font to the font that the renderer gives it", async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), "preview-parity-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  // Stands in for the font of the executor image, which is last in the chain.
  const installed = path.join(work, "installed.ttf");
  const last = BUNDLED_FONTS.find((font) => font.id === "cairo")!;
  await writeFile(installed, await readBundledFont(last));
  const registry = BUNDLED_FONTS.map(({ id: fontId, metadata }) => ({
    id: fontId,
    scripts: metadata.scripts,
  }));
  /** The first face that has a character draws it. */
  const drawnBy = (faces: readonly { name: string; unicodeRange: string }[], character: string) =>
    faces.find(({ unicodeRange }) =>
      unicodeRange.split(",").some((range) => {
        const [first, end] = range
          .slice(2)
          .split("-")
          .map((hex) => parseInt(hex, 16));
        const code = character.codePointAt(0)!;
        return code >= first! && code <= (end ?? first!);
      }),
    )?.name;
  const cases = (["inter", "montserrat", "noto-sans-arabic", "cairo"] as const).flatMap((chosen) =>
    ["مرحبا ٢٠٢٦،", "(hi) 26 é?", "سنة 2026"].map((text) => ({ chosen, text })),
  );
  for (const { chosen, text } of cases) {
    const timeline = savedTimeline();
    timeline.captionsV1![0]!.blocks[0]!.lines[0]![0]!.text = text;
    timeline.fontRolesV1 = { captions: chosen };
    assert.deepEqual(previewFontIds(timeline), [chosen]);
    const input = parseRenderInput({
      schemaVersion: 1,
      renderVersion: "a".repeat(64),
      compositionId: "TimelineV1",
      correlationId: "preview-parity",
      props: { timeline, ...editorPresentation() },
    }) as TimelineInput;
    const rendered = await planTextFaces(
      input,
      mapTimeline(input),
      [],
      await mkdtemp(path.join(work, "render-")),
      installed,
    );
    const preview = previewCompositionProps(timeline, registry).textFaces!;
    for (const character of text) {
      const name = drawnBy(rendered.captions, character);
      assert.equal(
        drawnBy(preview.captions, character),
        BUNDLED_FONTS.find((font) => name?.startsWith(font.sha256))?.id,
        `${chosen}: ${character}`,
      );
    }
  }
});
