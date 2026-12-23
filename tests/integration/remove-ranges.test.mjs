import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const { AbortController, URL } = globalThis;
const require = createRequire(import.meta.url);
const { Timeline, replay } = require("../../packages/domain/dist/index.js");
const { ToolRegistry, registerEditingTools } = require("../../packages/tool-sdk/dist/index.js");
const {
  renderEngine,
} = require("../../workers/render-worker/dist/application/strategy-selection.js");
const {
  renderFfmpegCut,
} = require("../../workers/render-worker/dist/infrastructure/ffmpeg-render.js");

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
/** Loudest sample within `ms` either side of a time. */
function peak(samples, us, ms) {
  const centre = Math.round((us * RATE) / 1e6),
    reach = Math.round((ms * RATE) / 1000);
  return Math.max(...samples.slice(centre - reach, centre + reach + 1).map(Math.abs));
}

test("US-309: a remove-ranges proposal renders with ramped joins on the silence fixture", async () => {
  const registry = registerEditingTools(new ToolRegistry(), {
    authorize: async () => undefined,
    timeline: async () => timeline,
  });
  const tool = registry.lookup("editing.remove-ranges", "1.0.0");
  const { output } = await tool.binding.tool.start(
    {
      clipId: id(5),
      // Two cuts inside the tones, where a hard cut would click, and one real silence.
      ranges: [
        { startUs: "200000", endUs: "520000", source: "explicit" },
        { startUs: "1000000", endUs: "2000000", source: "silence" },
        { startUs: "2280000", endUs: "2600000", source: "repetition" },
      ],
      paddingUs: "120000",
      minimumClipUs: "200000",
    },
    context,
  ).result;
  registry.validate(tool, "output", output);
  const edited = replay(timeline, {
    schemaVersion: "1.2.0",
    timelineId: timeline.id,
    commands: output.commands,
  });
  assert.equal(edited.composition.durationUs, 2600000n);
  const input = {
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    correlationId: "test",
    width: 320,
    height: 180,
    frameRate: { numerator: 25, denominator: 1 },
    durationInFrames: 65,
    props: {
      timeline: edited.toSnapshot(),
      components: [],
      captionStyle: { fontSize: 16, color: "#ffffff", background: "#000000", direction: "auto" },
      background: "#000000",
    },
  };
  assert.equal(renderEngine(input), "ffmpeg");

  const work = await mkdtemp(path.join(tmpdir(), "remove-ranges-"));
  try {
    const bytes = await readFile(fixture),
      sha256 = createHash("sha256").update(bytes).digest("hex");
    await copyFile(fixture, path.join(work, "source.mp4"));
    await renderFfmpegCut(
      input,
      [
        {
          sourceId: id(3),
          kind: "video",
          durationUs: "4000000",
          name: "source.mp4",
          byteSize: bytes.length,
          sha256,
        },
      ],
      work,
      context.signal,
      () => {},
    );
    const samples = decode(path.join(work, "output.mp4"));
    assert.ok(Math.abs(samples.length - 2.6 * RATE) <= 1024);
    const joins = edited.tracks[0].clips.slice(1).map((c) => Number(c.timelineStartUs));
    assert.deepEqual(joins, [200000, 800000, 1200000]);
    for (const join of [joins[0], joins[2]]) {
      const tone = Math.min(peak(samples, join - 40000, 10), peak(samples, join + 40000, 10)),
        atJoin = peak(samples, join, 0.25);
      assert.ok(tone > 0.05, `tone surrounds the join at ${join}: ${tone}`);
      assert.ok(atJoin < tone * 0.25, `ramped join at ${join}: ${atJoin} of ${tone}`);
    }
    assert.equal(
      createHash("sha256")
        .update(await readFile(fixture))
        .digest("hex"),
      sha256,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
