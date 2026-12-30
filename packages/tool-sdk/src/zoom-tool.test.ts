import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Clip,
  ReframeTimeline,
  Timeline,
  Track,
  ZOOM_UNIT,
  applyCommand,
  applyInverse,
  frameRate,
  reframeAt,
  zoomAt,
  type EditCommand,
} from "@editagent/domain";
import { ToolExecutor, type ToolAuthority, type ToolCall } from "./executor.js";
import { registerReframeTool } from "./reframe-tool.js";
import { ToolRegistry } from "./registry.js";
import type { SubjectTrackReader } from "./subject-evidence.js";
import { MemoryAudit, ids } from "./test-support.js";
import { ToolError, contentHash } from "./validation.js";
import { registerZoomTool } from "./zoom-tool.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [speaker, screen, audioTrack] = [id(1), id(2), id(3)];
const [speakerClip, screenClip, audioClip] = [id(10), id(11), id(12)];
const fixture = () =>
  new Timeline(ids.timeline, ids.project, "0", {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: frameRate(25n, 1n),
      durationUs: 8000000n,
    },
    sources: [speaker, screen].map((source) => ({
      id: source,
      kind: "video" as const,
      durationUs: "8000000",
    })),
    tracks: [
      new Track(ids.track, ids.timeline, "video", [
        new Clip(speakerClip, ids.track, "0", "8000000", {
          sourceId: speaker,
          timelineStartUs: "0",
        }),
      ]),
      new Track(ids.command, ids.timeline, "overlay", [
        new Clip(screenClip, ids.command, "0", "2000000", { kind: "overlay", sourceId: screen }),
      ]),
      new Track(audioTrack, ids.timeline, "audio", [
        new Clip(audioClip, audioTrack, "0", "8000000", { kind: "audio", sourceId: speaker }),
      ]),
    ],
  });
/** A face of 220 x 280 whose left edge is at `x(second)`. */
const subjectTrack = (x: (second: number) => number = () => 1300) => ({
  schemaVersion: "1.0.0",
  assetId: speaker,
  sourceSha256: "a".repeat(64),
  sourceDurationUs: "8000000",
  width: 1920,
  height: 1080,
  producer: { name: "synthetic", version: "1.0.0" },
  segments: [
    {
      startUs: "0",
      endUs: "8000000",
      observations: Array.from({ length: 200 }, (_, i) => ({
        atUs: String(i * 40000),
        x: x(i / 25),
        y: 200,
        width: 220,
        height: 280,
        confidence: 0.9,
      })),
    },
  ],
});
function setup(
  options: { track?: unknown; width?: number; timeline?: Timeline; onRead?: () => void } = {},
) {
  const timeline = options.timeline ?? fixture(),
    denied = new Set<string>(),
    asked: string[] = [];
  let reads = 0;
  const authority: ToolAuthority = {
    authorize: async (call, permissions) => {
      if (call.resource.kind === "asset") asked.push(`${call.resource.id} ${permissions.join()}`);
      if (
        call.callerId !== ids.owner ||
        call.projectId !== ids.project ||
        denied.has(call.resource.id)
      )
        throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const tracks: SubjectTrackReader = {
    read: async (project, asset, sourceSha256, trackSha256) => {
      reads++;
      options.onRead?.();
      assert.deepEqual(
        [project, asset, sourceSha256, trackSha256],
        [ids.project, speaker, "a".repeat(64), "b".repeat(64)],
      );
      return { width: options.width ?? 1920, height: 1080, track: options.track ?? subjectTrack() };
    },
  };
  const registry = registerZoomTool(
    registerReframeTool(new ToolRegistry(), authority, tracks),
    authority,
    tracks,
  );
  return {
    timeline,
    denied,
    asked,
    reads: () => reads,
    executor: new ToolExecutor(registry, authority, new MemoryAudit()),
  };
}
const subject = { assetId: speaker, sourceSha256: "a".repeat(64), trackSha256: "b".repeat(64) };
const call = (change: object = {}): ToolCall => ({
  name: "editing.add-zoom",
  version: "1.0.0",
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline", id: ids.timeline },
  input: {
    clipId: speakerClip,
    startUs: "2000000",
    endUs: "4000000",
    easeInUs: "500000",
    easeOutUs: "500000",
    easing: "ease-in-out",
    intensity: 1.5,
    subjects: [subject],
    ...change,
  },
});
const refused = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;
function zooming(commands: readonly EditCommand[]) {
  assert.equal(commands.length, 1);
  const command = commands[0]!;
  assert.ok(command.type === "AddZoom");
  return command;
}
const propose = async (options: Parameters<typeof setup>[0], change: object = {}) =>
  zooming(
    (await setup(options).executor.executeWithIdentity(id(100), call(change), "no_run")).commands,
  );

test("proposes one deterministic, undoable command that records the intensity", async () => {
  const s = setup(),
    before = s.timeline.toSnapshot();
  const [first, second] = [
    await s.executor.executeWithIdentity(id(100), call(), "no_run"),
    await setup().executor.executeWithIdentity(id(100), call(), "no_run"),
  ];
  assert.deepEqual(first.commands, second.commands);
  assert.equal((first.output as { basisSha256: string }).basisSha256, contentHash(before));
  assert.deepEqual(s.timeline.toSnapshot(), before, "The proposal itself changes nothing");
  const command = zooming(first.commands);
  assert.equal(command.schemaVersion, 7);
  assert.equal(command.payload.clipId, speakerClip);
  const applied = applyCommand(s.timeline, command);
  const effect = applied.timeline.tracks[0]!.clips[0]!.effects[0]!;
  assert.equal(effect.zoom?.intensity, 1.5);
  assert.deepEqual(applyInverse(applied.timeline, applied.inverse).toSnapshot(), before);
});

test("keeps the subject in the picture and weakens the zoom when the subject moves", async () => {
  const still = (await propose({})).payload.zoom,
    // 200 px a second: 400 px during the zoom.
    moving = (await propose({ track: subjectTrack((s) => 700 + s * 100) }, { intensity: 3 }))
      .payload.zoom;
  assert.ok(Math.abs(still.window.size / ZOOM_UNIT - 1 / 1.5) < 1e-5);
  assert.equal(moving.intensity, 3, "The request is recorded, not the effective scale");
  assert.ok(moving.window.size / ZOOM_UNIT > 1 / 3);
  for (const [zoom, x] of [
    [still, () => 1300],
    [moving, (s: number) => 700 + s * 100],
  ] as const)
    for (let i = 50; i < 100; i++) {
      const at = zoomAt(zoom, i * 40000)!,
        left = x(i / 25);
      assert.ok(at.x * 1920 <= left && (at.x + at.size) * 1920 >= left + 220, `x at frame ${i}`);
      assert.ok(at.y * 1080 <= 200 && (at.y + at.size) * 1080 >= 480, `y at frame ${i}`);
    }
});

test("anchors at the point or at the center when there is no track", async () => {
  const s = setup();
  const center = zooming(
    (await s.executor.executeWithIdentity(id(100), call({ subjects: [], intensity: 2 }), "no_run"))
      .commands,
  ).payload.zoom.window;
  assert.deepEqual(center, { x: 250000, y: 250000, size: 500000 });
  assert.equal(s.reads(), 0);
  const { window } = (
    await propose({}, { subjects: [], intensity: 2, point: { xPermille: 1000, yPermille: 0 } })
  ).payload.zoom;
  assert.deepEqual(window, { x: 500000, y: 0, size: 500000 });
});

test("zooms inside the reframed crop", async () => {
  const s = setup();
  const [reframe] = (
    await s.executor.executeWithIdentity(
      id(101),
      {
        ...call(),
        name: "editing.reframe-video",
        input: { aspectRatio: "9:16", noSubject: "center-crop", subjects: [subject] },
      },
      "no_run",
    )
  ).commands;
  assert.ok(reframe?.type === "ReframeTimeline");
  const timeline = applyCommand(s.timeline, reframe).timeline;
  const { zoom } = (await propose({ timeline })).payload,
    path = timeline.tracks[0]!.clips[0]!.effects.find((e) => e.reframe)!.reframe!;
  for (let i = 50; i < 100; i++) {
    const at = zoomAt(zoom, i * 40000)!,
      crop = reframeAt(path, i * 40000);
    const left = crop.x + at.x * 607.5,
      right = left + at.size * 607.5;
    assert.ok(left <= 1300 && right >= 1520, `frame ${i}`);
  }
  // A second reframe would move the crop under the zoom.
  const zoomed = applyCommand(timeline, await propose({ timeline })).timeline;
  assert.throws(() => applyCommand(zoomed, ReframeTimeline(id(102), zoomed.id, reframe.payload)));
});

test("refuses arguments outside the closed schema", async () => {
  for (const change of [
    { easing: "bounce" },
    { easing: "cubic-bezier(0,9,1,9)" },
    { intensity: 1 },
    { intensity: 3.01 },
    { intensity: "1.5" },
    { startUs: 2000000 },
    { startUs: "2000000.5" },
    { startUs: "-1" },
    { endUs: "4000000\n" },
    { point: { xPermille: 1001, yPermille: 0 } },
    { point: { xPermille: 0.5, yPermille: 0 } },
    { subjects: [subject, subject] },
    { subjects: [{ ...subject, track: subjectTrack() }] },
    { subjects: [{ ...subject, trackSha256: "b".repeat(64) + "\n" }] },
    { window: { x: 0, y: 0, size: 1 } },
  ])
    await assert.rejects(
      setup().executor.executeWithIdentity(id(100), call(change), "no_run"),
      refused("invalid_input"),
      JSON.stringify(change),
    );
});

test("refuses a clip without a picture, an unknown clip and the subject of another source", async () => {
  for (const change of [
    { clipId: audioClip },
    { clipId: id(77) },
    { clipId: screenClip },
    { subjects: [{ ...subject, assetId: screen }] },
  ]) {
    const s = setup();
    await assert.rejects(
      s.executor.executeWithIdentity(id(100), call(change), "no_run"),
      (error: unknown) => error instanceof ToolError && /invalid_input|denied/.test(error.code),
      JSON.stringify(change),
    );
    assert.equal(s.reads(), 0);
  }
});

test("refuses a range that the timeline cannot hold", async () => {
  const { timeline } = setup();
  const zoomed = applyCommand(timeline, await propose({})).timeline;
  for (const [name, options, change] of [
    ["end before start", {}, { startUs: "4000000", endUs: "2000000" }],
    ["moves longer than the range", {}, { easeInUs: "1500001" }],
    ["outside the clip", {}, { startUs: "9000000", endUs: "9500000" }],
    ["overlaps another zoom", { timeline: zoomed }, { startUs: "3000000", endUs: "5000000" }],
    // The face crosses the whole frame during the zoom.
    ["no room around the subject", { track: subjectTrack((s) => (s < 3 ? 0 : 1700)) }, {}],
  ] as const)
    await assert.rejects(propose(options, change), refused("invalid_commands"), name);
});

test("authorizes the shown asset, also when the call names no subject", async () => {
  const s = setup();
  await s.executor.executeWithIdentity(id(100), call(), "no_run");
  assert.ok(s.asked.includes(`${speaker} project.read,asset.read,analysis.read`));
  for (const subjects of [[], [subject]]) {
    const denied = setup();
    denied.denied.add(speaker);
    await assert.rejects(
      denied.executor.executeWithIdentity(id(100), call({ subjects }), "no_run"),
      refused("denied"),
    );
    assert.equal(denied.reads(), 0);
  }
});

test("the executor refuses the command when the asset loses access during the run", async () => {
  const s = setup({ onRead: () => s.denied.add(speaker) });
  await assert.rejects(
    s.executor.executeWithIdentity(id(100), call(), "no_run"),
    refused("denied"),
  );
  assert.equal(s.reads(), 1);
});

test("refuses a track that is malformed or describes another source", async () => {
  const track = subjectTrack();
  for (const [name, options] of Object.entries({
    "not an object": { track: "x" },
    "NaN box": { track: subjectTrack(() => NaN) },
    "other asset": { track: { ...track, assetId: screen } },
    "other source bytes": { track: { ...track, sourceSha256: "c".repeat(64) } },
    "other duration": { track: { ...track, sourceDurationUs: "9000000" } },
    "size differs from the inspected media": { width: 1280 },
  }))
    await assert.rejects(propose(options), refused("invalid_subject"), name);
});
