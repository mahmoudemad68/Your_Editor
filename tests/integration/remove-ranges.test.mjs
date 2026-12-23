import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const { AbortController, URL, structuredClone } = globalThis;
const require = createRequire(import.meta.url);
const { Timeline, replay } = require("../../packages/domain/dist/index.js");
const { ToolRegistry, registerEditingTools } = require("../../packages/tool-sdk/dist/index.js");
const {
  renderEngine,
} = require("../../workers/render-worker/dist/application/strategy-selection.js");
const {
  renderFfmpegCut,
} = require("../../workers/render-worker/dist/infrastructure/ffmpeg-render.js");
const { timelineAudio } = require("../../workers/render-worker/dist/application/timeline-audio.js");
const { mapTimeline } = require("../../workers/render-worker/dist/application/timeline-mapping.js");
const { renderAudioMix } = require("../../workers/render-worker/dist/infrastructure/audio-mix.js");
const { writeAudioMix } = require("../../packages/media-core/dist/index.js");

const id = (n) => `018f6b6e-7c3a-7${String(n).padStart(3, "0")}-8d3e-9c0b1a2d3e4f`;
const fixture = new URL("../fixtures/media/silence-gaps.mp4", import.meta.url);
const RATE = 48000;
/** Tone and silence alternate every second; 25 fps, 4 s. */
const timeline = Timeline.restore({
  id: id(1),
  projectId: id(2),
  createdAt: "0",
  composition: {
    width: 320,
    height: 180,
    frameRate: { numerator: "25", denominator: "1" },
    durationUs: "4000000",
  },
  sources: [{ id: id(3), kind: "video", durationUs: "4000000" }],
  tracks: [
    {
      id: id(4),
      timelineId: id(1),
      kind: "video",
      transitions: [],
      clips: [
        {
          id: id(5),
          trackId: id(4),
          kind: "video",
          inPoint: "0",
          outPoint: "4000000",
          timelineStartUs: "0",
          sourceId: id(3),
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: 0,
          effects: [],
        },
      ],
    },
  ],
});
const context = {
  executionId: id(6),
  callerId: id(7),
  projectId: id(2),
  resource: { kind: "timeline", id: id(1) },
  signal: new AbortController().signal,
  progress: async () => undefined,
};
/** Mono samples as decoded by an independent FFmpeg process. */
function decode(file) {
  const bytes = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"],
    { timeout: 30000, maxBuffer: 16 * 1024 * 1024 },
  );
  return Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
}
/** Small grey pictures of every frame. */
function frames(file) {
  const size = 80 * 45,
    bytes = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", file, "-an", "-vf", "scale=80:45", "-pix_fmt", "gray"].concat([
        "-f",
        "rawvideo",
        "pipe:1",
      ]),
      { timeout: 30000, maxBuffer: 16 * 1024 * 1024 },
    );
  assert.equal(bytes.length % size, 0);
  return Array.from({ length: bytes.length / size }, (_, i) => [
    ...bytes.subarray(i * size, (i + 1) * size),
  ]);
}
/** Loudest sample within `ms` either side of a time. */
function peak(samples, us, ms) {
  const centre = Math.round((us * RATE) / 1e6),
    reach = Math.round((ms * RATE) / 1000);
  return Math.max(...samples.slice(centre - reach, centre + reach + 1).map(Math.abs));
}
/** Proposes the removal through the registered tool and replays its one command. */
async function removeRanges(ranges, options) {
  const registry = registerEditingTools(new ToolRegistry(), {
    authorize: async () => undefined,
    timeline: async () => timeline,
  });
  const tool = registry.lookup("editing.remove-ranges", "1.0.0");
  const { output } = await tool.binding.tool.start({ clipId: id(5), ranges, ...options }, context)
    .result;
  registry.validate(tool, "output", output);
  assert.equal(output.commands.length, 1);
  return replay(timeline, {
    schemaVersion: "1.2.0",
    timelineId: timeline.id,
    commands: output.commands,
  });
}
function renderInput(edited) {
  return {
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    correlationId: "test",
    width: 320,
    height: 180,
    frameRate: { numerator: 25, denominator: 1 },
    durationInFrames: Number(edited.composition.durationUs / 40000n),
    props: {
      timeline: edited.toSnapshot(),
      components: [],
      captionStyle: { fontSize: 16, color: "#ffffff", background: "#000000", direction: "auto" },
      background: "#000000",
    },
  };
}
/** Renders the edited timeline like the worker does and hands the work directory to `check`. */
async function render(edited, check) {
  const input = renderInput(edited);
  assert.equal(renderEngine(input), "ffmpeg");
  const work = await mkdtemp(path.join(tmpdir(), "remove-ranges-"));
  try {
    const bytes = await readFile(fixture),
      sha256 = createHash("sha256").update(bytes).digest("hex"),
      name = `${sha256}.mp4`;
    await copyFile(fixture, path.join(work, name));
    const assets = [
      {
        sourceId: id(3),
        kind: "video",
        durationUs: "4000000",
        name,
        byteSize: bytes.length,
        sha256,
      },
    ];
    await renderFfmpegCut(input, assets, work, context.signal, () => {});
    await check({ input, work, source: path.join(work, name) });
    // The original is only read.
    assert.equal(
      createHash("sha256")
        .update(await readFile(fixture))
        .digest("hex"),
      sha256,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
const joinsOf = (edited) => edited.tracks[0].clips.slice(1).map((c) => Number(c.timelineStartUs));

test("US-309: a remove-ranges proposal renders with ramped joins on the silence fixture", async () => {
  const edited = await removeRanges(
    // Two cuts inside the tones, where a hard cut would click, and one real silence.
    [
      { startUs: "200000", endUs: "520000", source: "explicit" },
      { startUs: "1000000", endUs: "2000000", source: "silence" },
      { startUs: "2280000", endUs: "2600000", source: "repetition" },
    ],
    { paddingUs: "120000", minimumClipUs: "200000" },
  );
  assert.equal(edited.composition.durationUs, 2600000n);
  await render(edited, async ({ work }) => {
    const samples = decode(path.join(work, "output.mp4"));
    assert.ok(Math.abs(samples.length - 2.6 * RATE) <= 1024);
    const joins = joinsOf(edited);
    assert.deepEqual(joins, [200000, 800000, 1200000]);
    for (const join of [joins[0], joins[2]]) {
      const tone = Math.min(peak(samples, join - 40000, 10), peak(samples, join + 40000, 10)),
        atJoin = peak(samples, join, 0.25);
      assert.ok(tone > 0.05, `tone surrounds the join at ${join}: ${tone}`);
      assert.ok(atJoin < tone * 0.25, `ramped join at ${join}: ${atJoin} of ${tone}`);
    }
  });
});

test("US-309: twenty clips keep ramped joins and exact frames, unlike hard cuts", async (t) => {
  const edited = await removeRanges(
    Array.from({ length: 19 }, (_, i) => ({
      startUs: String(i * 200000 + 120000),
      endUs: String(i * 200000 + 200000),
      source: "filler",
    })),
    { paddingUs: "0", minimumClipUs: "100000" },
  );
  assert.equal(edited.tracks[0].clips.length, 20);
  assert.equal(edited.composition.durationUs, 2480000n);
  await render(edited, async ({ input, work, source }) => {
    const output = path.join(work, "output.mp4"),
      control = path.join(work, "hard-cuts.wav"),
      { samples: length, parts } = timelineAudio(mapTimeline(input), new Set([id(3)]));
    assert.equal(length, 2.48 * RATE);
    await writeAudioMix(
      {
        samples: length,
        output: control,
        parts: parts.map(({ sourceId: _source, ...part }) => ({
          ...part,
          path: source,
          rampIn: false,
          rampOut: false,
        })),
      },
      { signal: context.signal, timeoutMs: 30000 },
    );
    const ramped = decode(output),
      hard = decode(control);
    assert.ok(Math.abs(ramped.length - length) <= 1024);
    // Joins with the fixture's tone on both sides; the others lie in its silent seconds.
    const measured = joinsOf(edited)
      .map((join) => ({
        join,
        tone: Math.min(peak(hard, join - 30000, 10), peak(hard, join + 30000, 10)),
        ramped: peak(ramped, join, 0.25),
        hard: peak(hard, join, 0.25),
      }))
      .filter((m) => m.tone > 0.05);
    assert.ok(measured.length >= 8, `${measured.length} joins inside a tone`);
    for (const m of measured) {
      assert.ok(m.ramped < m.tone * 0.25, `ramped join: ${JSON.stringify(m)}`);
      assert.ok(m.hard > m.tone * 0.4, `the control still clicks: ${JSON.stringify(m)}`);
    }
    t.diagnostic(JSON.stringify(measured));

    // An effect sends the same cuts to Remotion, whose only sound is this staged file.
    const styled = structuredClone(input);
    Object.assign(styled.props.timeline.tracks[0].clips[0], { opacity: 0.5, volumeDb: -6 });
    assert.equal(renderEngine(styled), "remotion");
    const name = await renderAudioMix(
      mapTimeline(styled),
      [{ sourceId: id(3), name: path.basename(source) }],
      new Set([id(3)]),
      work,
      context.signal,
    );
    assert.match(name, /^[a-f0-9]{64}\.wav$/);
    const soundtrack = decode(path.join(work, name));
    assert.equal(soundtrack.length, length);
    for (const m of measured)
      assert.ok(peak(soundtrack, m.join, 0.25) < m.tone * 0.25, `Remotion join at ${m.join}`);
    const level = peak(soundtrack, 60000, 20) / peak(hard, 60000, 20);
    assert.ok(Math.abs(level - 10 ** (-6 / 20)) < 0.01, `clip gain ${level}`);

    // The shared decoder keeps exactly the frames of the canonical timeline.
    const kept = edited.tracks[0].clips.flatMap((c) =>
      Array.from(
        { length: Number((c.outPoint - c.inPoint) / 40000n) },
        (_, i) => Number(c.inPoint / 40000n) + i,
      ),
    );
    const rendered = frames(output),
      original = frames(source);
    assert.equal(rendered.length, 62);
    assert.equal(kept.length, 62);
    const difference = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
    // Neighbouring source frames differ, so the closest one identifies the frame.
    const closest = (frame) =>
      original.reduce(
        (best, candidate, i) => {
          const distance = difference(frame, candidate);
          return distance < best.distance ? { i, distance } : best;
        },
        { i: -1, distance: Infinity },
      ).i;
    assert.deepEqual(rendered.map(closest), kept);
  });
});
