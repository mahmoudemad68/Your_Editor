import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandBus, Timeline, parseCommand, replay, type EditCommand } from "@editagent/domain";
import { ToolRegistry } from "./registry.js";
import { ToolExecutor } from "./executor.js";
import { ToolError } from "./validation.js";
import {
  registerEditingTools,
  editingToolManifests,
  validateEditingParameters,
} from "./editing-tools.js";
import type { CaptionEvidenceReader } from "./caption-tools.js";
import { ids, authority, MemoryAudit } from "./test-support.js";
const snapshot = {
  id: ids.timeline,
  projectId: ids.project,
  createdAt: "0",
  composition: {
    width: 64,
    height: 64,
    frameRate: { numerator: "30000", denominator: "1001" },
    durationUs: "2002000",
  },
  sources: [{ id: ids.tool, kind: "video" as const, durationUs: "2002000" }],
  tracks: [
    {
      id: ids.track,
      timelineId: ids.timeline,
      kind: "video" as const,
      transitions: [],
      clips: [
        {
          id: ids.caption,
          trackId: ids.track,
          kind: "video" as const,
          inPoint: "0",
          outPoint: "2002000",
          timelineStartUs: "0",
          sourceId: ids.tool,
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: 0,
          effects: [],
        },
      ],
    },
  ],
};
for (const unexpected of [false, true]) {
  test(`final command validation preserves ${unexpected ? "unexpected internal failure" : "typed invalid proposal"} classification`, async () => {
    const original = Timeline.restore(snapshot),
      advanced = structuredClone(snapshot);
    advanced.tracks[0]!.clips[0]!.outPoint = "1001000";
    const broken = Object.create(original) as Timeline;
    Object.defineProperty(broken, "toSnapshot", {
      value: () => {
        throw new Error("private internal failure control");
      },
    });
    let reads = 0;
    const auth = {
        ...authority,
        timeline: async () =>
          ++reads === 1 ? original : unexpected ? broken : Timeline.restore(advanced),
      },
      audit = new MemoryAudit();
    const executor = new ToolExecutor(registerEditingTools(new ToolRegistry(), auth), auth, audit);
    await assert.rejects(
      executor.execute({
        name: "editing.trim-video",
        version: "1.0.0",
        callerId: ids.owner,
        projectId: ids.project,
        resource: { kind: "timeline", id: ids.timeline },
        input: { clipId: ids.caption, startUs: "0", endUs: "1800000" },
      }),
      (error: unknown) => {
        assert.ok(error instanceof ToolError);
        assert.equal(error.code, unexpected ? "execution_failed" : "invalid_commands");
        assert.equal(error.message.includes("private internal failure control"), false);
        return true;
      },
    );
    assert.equal(reads, 2);
    const row = [...audit.rows.values()][0]!;
    assert.equal(row.outcome, "failed");
    assert.equal(row.code, unexpected ? "execution_failed" : "invalid_commands");
    assert.equal(row.costMicros, 0);
    assert.deepEqual(original.toSnapshot(), snapshot);
  });
}
test("eight manifests preserve strict SDK registration and function-schema export", () => {
  const registry = registerEditingTools(new ToolRegistry(), authority);
  assert.equal(registry.discover().length, 8);
  assert.equal(registry.exportFunctions().length, 8);
  for (const m of editingToolManifests()) {
    assert.equal(m.version, "1.0.0");
    assert.equal(m.inputSchema.additionalProperties, false);
    assert.equal(m.outputSchema.additionalProperties, false);
  }
  assert.throws(() => editingToolManifests(-1));
});
test("trim and split produce frame-snapped replayable commands without mutating authoritative timeline", async () => {
  const timeline = Timeline.restore(snapshot),
    auth = { ...authority, timeline: async () => timeline };
  const executor = new ToolExecutor(
    registerEditingTools(new ToolRegistry(), auth),
    auth,
    new MemoryAudit(),
  );
  for (const [name, input] of [
    ["trim-video", { clipId: ids.caption, startUs: "300000", endUs: "1600000" }],
    ["split-video", { clipId: ids.caption, atUs: "1000000" }],
  ] as const) {
    const result = await executor.execute({
      name: `editing.${name}`,
      version: "1.0.0",
      callerId: ids.owner,
      projectId: ids.project,
      resource: { kind: "timeline", id: ids.timeline },
      input,
    });
    assert.equal(result.record.outcome, "succeeded");
    assert.equal(result.record.costMicros, 0);
    const cmd = parseCommand(result.commands[0]);
    const output = replay(timeline, { schemaVersion: 1, timelineId: timeline.id, commands: [cmd] });
    assert.deepEqual(timeline.toSnapshot(), snapshot);
    if (cmd.type === "SplitClip") {
      assert.equal(output.tracks[0]!.clips.length, 2);
      assert.equal(cmd.payload.atUs, "1001000");
    } else {
      assert.equal(cmd.type, "TrimClip");
      if (cmd.type !== "TrimClip") throw new Error("Unexpected command");
      assert.equal(cmd.payload.startUs, "300300");
      assert.equal(cmd.payload.endUs, "1601600");
    }
  }
});
test("editing tools reject hostile fields, wrong types, protocols and invalid timing before work", () => {
  for (const value of [
    { assetId: ids.tool, width: 64, height: 64, path: "/etc/passwd" },
    { assetId: "http://metadata", width: 64, height: 64 },
    { assetId: ids.tool, width: NaN, height: 64 },
    { assetId: ids.tool, width: "64", height: 64 },
    { assetId: ids.tool, width: -2, height: 64 },
  ])
    assert.throws(() => validateEditingParameters("resize_video", value));
  assert.throws(() =>
    validateEditingParameters("trim_video", {
      clipId: ids.caption,
      startUs: "1e3",
      endUs: "2000000",
    }),
  );
  assert.throws(() => validateEditingParameters("concat_clips", { clips: [] }));
  for (const time of ["0\n", "300000\r", "01", "-1", "NaN", "Infinity"])
    assert.throws(() =>
      validateEditingParameters("split_video", { clipId: ids.caption, atUs: time }),
    );
  for (const width of [1, 3, 63, 4097])
    assert.throws(() =>
      validateEditingParameters("resize_video", { assetId: ids.tool, width, height: 64 }),
    );
  assert.throws(() =>
    validateEditingParameters("concat_clips", {
      clips: [
        { assetId: ids.tool, startUs: "0", endUs: "1000000" },
        { assetId: ids.tool, startUs: "500000", endUs: "1500000" },
      ],
    }),
  );
  assert.throws(() =>
    validateEditingParameters("normalize_audio", {
      assetId: ids.tool,
      targetLufs: -23,
      truePeakDb: -1,
      loudnessRange: 7,
      filter: "movie=/etc/passwd",
    }),
  );
});

interface RemovalOutput {
  basisSha256: string;
  evidence: { assetId: string; words: boolean };
}
type RemoveRangesCommand = Extract<EditCommand, { type: "RemoveRanges" }>;
/** A 10 s, 25 fps clip whose effect and full-length music track must survive the ripple. */
const removalSnapshot = () => {
  const value = structuredClone(snapshot);
  value.composition.frameRate = { numerator: "25", denominator: "1" };
  value.composition.durationUs = value.sources[0]!.durationUs = "10000000";
  const clip = value.tracks[0]!.clips[0]!,
    music = structuredClone(value.tracks[0]!);
  clip.outPoint = "10000000";
  const effects = [{ id: ids.viewer, clipId: clip.id, kind: "gain" as const, value: -3 }];
  const audio = { ...structuredClone(clip), id: ids.command, trackId: ids.owner };
  return {
    ...value,
    tracks: [
      { ...value.tracks[0]!, clips: [{ ...clip, effects }] },
      {
        ...music,
        id: ids.owner,
        kind: "audio" as const,
        clips: [{ ...audio, kind: "audio" as const }],
      },
    ],
  };
};
const hashes = { sourceSha256: "a".repeat(64), analysisSha256: "b".repeat(64) };
const evidence: CaptionEvidenceReader = {
  read: async (project, asset, source, document) => {
    if (
      project !== ids.project ||
      asset !== ids.tool ||
      source !== hashes.sourceSha256 ||
      document !== hashes.analysisSha256
    )
      throw new ToolError("invalid_subject");
    return {
      version: "1.1.0",
      durationUs: "10000000",
      words: [
        { text: "so", startUs: "1000000", endUs: "1400000", confidence: null },
        { text: "um", startUs: "1600000", endUs: "2000000", confidence: null },
      ],
    };
  },
};
const removalInput = (change: Record<string, unknown> = {}) => ({
  clipId: ids.caption,
  ranges: [{ startUs: "4000000", endUs: "5000000", source: "silence" }],
  paddingUs: "80000",
  minimumClipUs: "200000",
  ...change,
});
function removal(
  input: unknown,
  options: { auth?: typeof authority; reader?: CaptionEvidenceReader; callerId?: string } = {},
) {
  const timeline = Timeline.restore(removalSnapshot()),
    auth = options.auth ?? { ...authority, timeline: async () => timeline },
    audit = new MemoryAudit();
  const executor = new ToolExecutor(
    registerEditingTools(new ToolRegistry(), auth, 1000, options.reader),
    auth,
    audit,
  );
  return {
    timeline,
    audit,
    run: () =>
      executor.execute({
        name: "editing.remove-ranges",
        version: "1.0.0",
        callerId: options.callerId ?? ids.owner,
        projectId: ids.project,
        resource: { kind: "timeline", id: ids.timeline },
        input,
      }),
  };
}
test("remove-ranges proposes undoable ripple cuts with per-range provenance", async () => {
  const ranges = [
    { startUs: "7000000", endUs: "8000000", source: "explicit" },
    { startUs: "4000000", endUs: "5000000", source: "silence" },
    { startUs: "1640000", endUs: "1960000", source: "filler" },
    { startUs: "7600000", endUs: "8400000", source: "repetition" },
    { startUs: "9000000", endUs: "9100000", source: "silence" },
  ];
  const { timeline, run, audit } = removal(removalInput({ ranges, ...hashes }), {
    reader: evidence,
  });
  const result = await run(),
    output = result.output as RemovalOutput;
  assert.equal(result.record.outcome, "succeeded");
  assert.equal(result.record.costMicros, 0);
  assert.equal(audit.rows.size, 1);
  assert.deepEqual(output.evidence, { assetId: ids.tool, words: true });
  // One command carries every cut and its provenance, so stored history has both.
  assert.equal(result.commands.length, 1);
  const command = result.commands[0] as RemoveRangesCommand;
  assert.equal(command.type, "RemoveRanges");
  assert.equal(command.id, result.record.id);
  assert.deepEqual(
    command.payload.removals.map(({ startUs, endUs, requested }) => ({
      startUs,
      endUs,
      requested,
    })),
    [
      { startUs: "1600000", endUs: "2000000", requested: [ranges[2]] },
      { startUs: "4080000", endUs: "4920000", requested: [ranges[1]] },
      { startUs: "7000000", endUs: "8400000", requested: [ranges[0], ranges[3]] },
    ],
  );
  // The padded silence would be empty, so it is reported rather than silently ignored.
  assert.deepEqual(command.payload.skipped, [ranges[4]]);

  const bus = new CommandBus(timeline);
  bus.apply(command);
  const edited = bus.timeline.toSnapshot();
  assert.equal(edited.composition.durationUs, "7360000");
  assert.deepEqual(edited.sources, removalSnapshot().sources);
  for (const track of edited.tracks) {
    assert.deepEqual(
      track.clips.map((c) => [c.sourceId, c.timelineStartUs, c.inPoint, c.outPoint]),
      [
        [ids.tool, "0", "0", "1600000"],
        [ids.tool, "1600000", "2000000", "4080000"],
        [ids.tool, "3680000", "4920000", "7000000"],
        [ids.tool, "5760000", "8400000", "10000000"],
      ],
    );
  }
  assert.ok(edited.tracks[0]!.clips.every((c) => c.effects[0]!.value === -3));
  bus.undo();
  assert.equal(bus.canUndo, false);
  assert.deepEqual(bus.timeline.toSnapshot(), timeline.toSnapshot());
  bus.redo();
  assert.deepEqual(bus.timeline.toSnapshot(), edited);
});
test("remove-ranges works without a transcript and says so", async () => {
  const result = await removal(removalInput()).run(),
    { evidence } = result.output as RemovalOutput;
  assert.equal(evidence.words, false);
  assert.deepEqual(
    (result.commands[0] as RemoveRangesCommand).payload.removals.map((r) => [r.startUs, r.endUs]),
    [["4080000", "4920000"]],
  );
});
test("remove-ranges rejects unsafe requests with typed errors and no proposal", async () => {
  const range = (startUs: unknown, endUs: unknown, source: unknown = "explicit") =>
    removalInput({ ranges: [{ startUs, endUs, source }] });
  for (const input of [
    removalInput({ ranges: [] }),
    removalInput({
      ranges: Array.from({ length: 101 }, () => ({
        startUs: "0",
        endUs: "1000000",
        source: "explicit",
      })),
    }),
    range("5000000", "5000000"),
    range("5000000", "4000000"),
    range("9000000", "10000001"),
    range("0", "9999999999"),
    range("0", "99999999999999999999"),
    range("-1", "1000000"),
    range("1e3", "1000000"),
    range("0\n", "1000000"),
    range(0, 1000000),
    range("0.5", "1000000"),
    range("0", "10000000"),
    range("4000000", "5000000", "music"),
    range("4000000", "5000000", "__proto__"),
    removalInput({ paddingUs: "1000001" }),
    removalInput({ paddingUs: "600000" }),
    removalInput({ minimumClipUs: "99999" }),
    removalInput({ minimumClipUs: "10000001" }),
    removalInput({ sourceSha256: hashes.sourceSha256 }),
    removalInput({ clipId: ids.viewer }),
    removalInput({ clipId: ids.command }),
    removalInput({ words: [] }),
    removalInput({ command: "-i /etc/passwd" }),
    null,
  ]) {
    const { run, audit } = removal(input);
    await assert.rejects(run(), (error: unknown) => {
      assert.ok(error instanceof ToolError);
      assert.equal(error.code, "invalid_input", JSON.stringify(input));
      return true;
    });
    assert.equal([...audit.rows.values()][0]!.code, "invalid_input");
  }
});
test("remove-ranges adds no authority: caller, asset and evidence checks all apply", async () => {
  const code = (expected: string) => (error: unknown) =>
    error instanceof ToolError && error.code === expected;
  const manifest = editingToolManifests().find((m) => m.name === "editing.remove-ranges")!;
  assert.deepEqual(manifest.permissions, [
    "project.read",
    "timeline.propose",
    "asset.read",
    "analysis.read",
  ]);
  assert.equal(manifest.mutating, true);
  await assert.rejects(removal(removalInput(), { callerId: ids.viewer }).run(), code("denied"));
  const timeline = Timeline.restore(removalSnapshot());
  await assert.rejects(
    removal(removalInput(), {
      auth: {
        authorize: async (c, p) => {
          if (c.resource.kind === "asset") throw new ToolError("denied");
          await authority.authorize(c, p);
        },
        timeline: async () => timeline,
      },
    }).run(),
    code("denied"),
  );
  // Hashes that match no persisted analysis, or no reader to check them with.
  const stale = removalInput({ ...hashes, analysisSha256: "c".repeat(64) });
  await assert.rejects(removal(stale, { reader: evidence }).run(), code("invalid_subject"));
  await assert.rejects(removal(removalInput(hashes)).run(), code("invalid_subject"));
  const shorter: CaptionEvidenceReader = {
    read: async (...args) => ({ ...(await evidence.read(...args)), durationUs: "9000000" }),
  };
  await assert.rejects(
    removal(removalInput(hashes), { reader: shorter }).run(),
    code("invalid_subject"),
  );
});
