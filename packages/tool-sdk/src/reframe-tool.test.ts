import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Clip,
  MAX_TIMELINE_REFRAME_POINTS,
  REFRAME_MOTION,
  Timeline,
  Track,
  applyCommand,
  applyInverse,
  frameRate,
  reframeAt,
  reframeJitter,
  reframePoints,
  type EditCommand,
} from "@editagent/domain";
import { ToolExecutor, type ToolAuthority, type ToolCall } from "./executor.js";
import { registerReframeTool, type SubjectTrackReader } from "./reframe-tool.js";
import { ToolRegistry } from "./registry.js";
import { MemoryAudit, ids } from "./test-support.js";
import { ToolError, contentHash } from "./validation.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [speaker, screen, audioTrack] = [id(1), id(2), id(3)];
const rate = frameRate(25n, 1n);
/** Two speaker clips, one overlay without a subject and an audio clip. */
const fixture = (speakerClips = 2) =>
  new Timeline(ids.timeline, ids.project, "0", {
    composition: { width: 1920, height: 1080, frameRate: rate, durationUs: 8000000n },
    sources: [speaker, screen].map((source) => ({
      id: source,
      kind: "video" as const,
      durationUs: "8000000",
    })),
    tracks: [
      new Track(
        ids.track,
        ids.timeline,
        "video",
        Array.from({ length: speakerClips }, (_, i) => {
          const length = 8000000 / speakerClips;
          return new Clip(id(10 + i), ids.track, String(i * length), String((i + 1) * length), {
            sourceId: speaker,
            timelineStartUs: String(i * length),
          });
        }),
      ),
      new Track(ids.command, ids.timeline, "overlay", [
        new Clip(ids.caption, ids.command, "0", "2000000", { kind: "overlay", sourceId: screen }),
      ]),
      new Track(audioTrack, ids.timeline, "audio", [
        new Clip(id(9), audioTrack, "0", "8000000", { kind: "audio", sourceId: speaker }),
      ]),
    ],
  });
const subjectTrack = () => ({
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
        // Walks from the left third to the right third, with detector noise.
        x: 300 + i * 5 + ((i * 7919) % 17) - 8,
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
  const registry = registerReframeTool(new ToolRegistry(), authority, tracks);
  return {
    registry,
    timeline,
    denied,
    asked,
    reads: () => reads,
    executor: new ToolExecutor(registry, authority, new MemoryAudit()),
  };
}
const subject = { assetId: speaker, sourceSha256: "a".repeat(64), trackSha256: "b".repeat(64) };
const call = (change: object = {}): ToolCall => ({
  name: "editing.reframe-video",
  version: "1.0.0",
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline", id: ids.timeline },
  input: {
    aspectRatio: "9:16",
    noSubject: "blurred-background",
    subjects: [subject],
    ...change,
  },
});
const refused = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;
function reframing(command: EditCommand | undefined) {
  assert.ok(command?.type === "ReframeTimeline");
  return command;
}

test("proposes one deterministic, undoable command that covers every picture clip", async () => {
  const s = setup(),
    before = s.timeline.toSnapshot();
  const [first, second] = [
    await s.executor.executeWithIdentity(id(100), call(), "no_run"),
    await setup().executor.executeWithIdentity(id(100), call(), "no_run"),
  ];
  assert.deepEqual(first.commands, second.commands);
  assert.equal(first.commands.length, 1);
  assert.equal((first.output as { basisSha256: string }).basisSha256, contentHash(before));
  assert.deepEqual(s.timeline.toSnapshot(), before, "The proposal itself changes nothing");
  const command = reframing(first.commands[0]);
  assert.deepEqual(
    command.payload.clips.map((c) => [c.clipId, c.reframe.segments.map((x) => x.layout)]),
    [
      [id(10), ["track"]],
      [id(11), ["track"]],
      [ids.caption, ["blur"]],
    ],
  );
  const applied = applyCommand(s.timeline, command);
  const { width, height } = applied.timeline.composition;
  assert.deepEqual([width, height], [1080, 1920]);
  assert.deepEqual(applyInverse(applied.timeline, applied.inverse).toSnapshot(), before);
  // The subject stays in the 607.5 px window, and the path has no jitter.
  const [a, b] = command.payload.clips.map((c) => c.reframe);
  for (let i = 0; i < 200; i++) {
    const { x } = reframeAt(i < 100 ? a! : b!, i * 40000),
      left = 300 + i * 5;
    assert.ok(x <= left && x + 607.5 >= left + 220, `frame ${i}`);
  }
  for (const path of [a!, b!]) assert.ok(reframeJitter(path, rate) <= REFRAME_MOTION.maxJitter);
});

test("works without any subject track, for every ratio and fallback", async () => {
  for (const [aspectRatio, size] of [
    ["9:16", [1080, 1920]],
    ["1:1", [1080, 1080]],
    ["16:9", [1920, 1080]],
  ] as const)
    for (const [noSubject, layout] of [
      ["center-crop", "center"],
      ["blurred-background", "blur"],
    ] as const) {
      const s = setup();
      const result = await s.executor.executeWithIdentity(
        id(100),
        call({ aspectRatio, noSubject, subjects: [] }),
        "no_run",
      );
      const command = reframing(result.commands[0]),
        { width, height } = applyCommand(s.timeline, command).timeline.composition;
      assert.deepEqual([width, height], size);
      assert.ok(
        command.payload.clips.every((c) => c.reframe.segments.every((x) => x.layout === layout)),
      );
      assert.equal(s.reads(), 0);
    }
});

test("keeps a timeline of many clips inside the path budget", async () => {
  const s = setup({ timeline: fixture(100) });
  const result = await s.executor.executeWithIdentity(id(100), call(), "no_run");
  const { clips } = reframing(result.commands[0]).payload;
  assert.equal(clips.length, 101);
  const points = clips.reduce((sum, c) => sum + reframePoints(c.reframe), 0);
  assert.ok(points <= MAX_TIMELINE_REFRAME_POINTS);
});

/** A subject that stands still in each of `count` ranges, with a gap of 1.1 s after each. The path
 * needs one segment and one keyframe for each range, and one segment for each gap. */
const stationary = (count: number, durationUs: number, startUs = 0) => ({
  ...subjectTrack(),
  sourceDurationUs: String(durationUs),
  segments: Array.from({ length: count }, (_, i) => {
    const from = startUs + i * 1600000;
    return {
      startUs: String(from),
      endUs: String(from + 500000),
      observations: [
        { atUs: String(from), x: 300, y: 200, width: 220, height: 280, confidence: 0.9 },
      ],
    };
  }),
});
/** Clips of the speaker, each over the whole source, then clips of the other source. */
function lineup(tracked: number, durationUs: number, plain: number) {
  let at = 0;
  const clip = (n: number, sourceId: string, length: number) => {
    const start = at;
    at += length;
    return new Clip(id(1000 + n), ids.track, "0", String(length), {
      sourceId,
      timelineStartUs: String(start),
    });
  };
  const clips = [
    ...Array.from({ length: tracked }, (_, i) => clip(i, speaker, durationUs)),
    ...Array.from({ length: plain }, (_, i) => clip(tracked + i, screen, 40000)),
  ];
  return new Timeline(ids.timeline, ids.project, "0", {
    composition: { width: 1920, height: 1080, frameRate: rate, durationUs: BigInt(at) },
    sources: [
      { id: speaker, kind: "video", durationUs: String(durationUs) },
      { id: screen, kind: "video", durationUs: "40000" },
    ],
    tracks: [new Track(ids.track, ids.timeline, "video", clips)],
  });
}
const points = async (timeline: Timeline, track: unknown) => {
  const s = setup({ timeline, track }),
    result = await s.executor.executeWithIdentity(id(100), call(), "no_run"),
    command = reframing(result.commands[0]);
  applyCommand(timeline, command);
  return command.payload.clips.map((c) => reframePoints(c.reframe));
};

test("gives a busy clip the points that the other clips do not need", async () => {
  // Seven ranges and the eight gaps around them.
  const durationUs = 1100000 + 7 * 1600000,
    used = await points(lineup(1, durationUs, 399), stationary(7, durationUs, 1100000));
  assert.equal(used.length, 400);
  assert.equal(used[0], 22);
  assert.equal(
    used.reduce((a, b) => a + b),
    421,
  );
});

test("refuses a timeline only when its clips need more points than the caps", async () => {
  // 667 ranges and the 666 gaps between them: exactly the cap of one clip.
  const durationUs = 666 * 1600000 + 500000,
    track = stationary(667, durationUs);
  assert.deepEqual(await points(lineup(4, durationUs, 0), track), [2000, 2000, 2000, 2000]);
  await assert.rejects(points(lineup(4, durationUs, 1), track), refused("invalid_commands"));
  // One gap more, at the end, is above the cap of one clip.
  const longer = durationUs + 1100000;
  await assert.rejects(
    points(lineup(1, longer, 0), stationary(667, longer)),
    refused("invalid_commands"),
  );
});

test("refuses arguments outside the closed schema", async () => {
  for (const change of [
    { aspectRatio: "4:5" },
    { noSubject: "none" },
    { subjects: [{ ...subject, track: subjectTrack() }] },
    { subjects: [{ ...subject, assetId: "../../etc/passwd" }] },
    { subjects: [{ ...subject, trackSha256: "b".repeat(64) + "\n" }] },
    { subjects: Array(17).fill(subject) },
    { width: 1080 },
  ])
    await assert.rejects(
      setup().executor.executeWithIdentity(id(100), call(change), "no_run"),
      refused("invalid_input"),
    );
});

test("refuses a repeated subject and an asset the timeline does not show", async () => {
  for (const subjects of [[subject, subject], [{ ...subject, assetId: id(77) }]]) {
    const s = setup();
    await assert.rejects(
      s.executor.executeWithIdentity(id(100), call({ subjects }), "no_run"),
      refused("invalid_input"),
    );
  }
});

test("authorizes every shown asset, also one that the call does not name", async () => {
  const allowed = setup();
  await allowed.executor.executeWithIdentity(id(100), call(), "no_run");
  assert.ok(allowed.asked.some((x) => x.startsWith(screen)));
  assert.ok(allowed.asked.includes(`${speaker} project.read,asset.read,analysis.read`));
  const s = setup();
  s.denied.add(screen);
  await assert.rejects(
    s.executor.executeWithIdentity(id(100), call(), "no_run"),
    refused("denied"),
  );
  assert.equal(s.reads(), 0);
});

test("the executor refuses the command when an unnamed asset loses access during the run", async () => {
  const s = setup({ onRead: () => s.denied.add(screen) });
  await assert.rejects(
    s.executor.executeWithIdentity(id(100), call(), "no_run"),
    refused("denied"),
  );
  assert.equal(s.reads(), 1);
});

test("refuses a track that is malformed or describes another source", async () => {
  const track = subjectTrack();
  const observation = track.segments[0]!.observations[0]!;
  for (const [name, options] of Object.entries({
    "not an object": { track: "x" },
    "NaN box": {
      track: {
        ...track,
        segments: [{ ...track.segments[0], observations: [{ ...observation, x: NaN }] }],
      },
    },
    "other asset": { track: { ...track, assetId: screen } },
    "other source bytes": { track: { ...track, sourceSha256: "c".repeat(64) } },
    "other duration": { track: { ...track, sourceDurationUs: "9000000" } },
    "size differs from the inspected media": { width: 1280 },
  }))
    await assert.rejects(
      setup(options).executor.executeWithIdentity(id(100), call(), "no_run"),
      refused("invalid_subject"),
      name,
    );
});

test("refuses a timeline without a picture", async () => {
  const timeline = new Timeline(ids.timeline, ids.project, "0");
  await assert.rejects(
    setup({ timeline }).executor.executeWithIdentity(id(100), call({ subjects: [] }), "no_run"),
    refused("invalid_input"),
  );
});
