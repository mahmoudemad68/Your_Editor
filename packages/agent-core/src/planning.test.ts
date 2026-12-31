import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Timeline,
  createUuidV7,
  frameTime,
  proposeRangeRemoval,
  type TimelineSnapshot,
} from "@editagent/domain";
import { createHash } from "node:crypto";
import {
  contentHash,
  editingToolManifests,
  registerEditingTools,
  ToolRegistry,
} from "@editagent/tool-sdk";
import {
  AgentRunSchema,
  AgentRunV1Schema,
  AgentExportV1Schema,
  AgentExportV1_1Schema,
  AgentStepEventV1Schema,
  AgentStepEventSchema,
  type EditPlanV1,
  type LoopConfigurationV1,
} from "@editagent/schemas";
import { buildAgentContext, type AgentContextSource } from "./context.js";
import { packagedPrompts } from "./prompts.js";
import {
  PlanningError,
  SilenceRemovalRefused,
  validateEditPlan,
  validateRenderProof,
  type AgentRenderProof,
} from "./planning.js";
import { boundedOperation } from "./loop.js";
import { checkedStepCommands } from "./step-commands.js";

test("a provider ignoring abort cannot outlive the controlled deadline or replay an unknown effect", async () => {
  const stop = new AbortController();
  const operation = boundedOperation(() => new Promise<never>(() => {}), stop.signal);
  stop.abort();
  await assert.rejects(operation, { message: "transport_unknown" });
  await assert.rejects(
    boundedOperation(async () => {
      throw new Error("private");
    }, new AbortController().signal),
  );
  assert.equal(await boundedOperation(async () => 42, new AbortController().signal), 42);
});

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
async function fixture(frameRate = { numerator: "25", denominator: "1" }, durationUs = "2000000") {
  const snapshot: TimelineSnapshot = {
    id: id(1),
    projectId: id(2),
    createdAt: "1",
    composition: {
      width: 320,
      height: 180,
      frameRate,
      durationUs,
    },
    sources: [{ id: id(3), kind: "video", durationUs }],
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
            outPoint: durationUs,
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
  };
  const timeline = Timeline.restore(snapshot),
    authority = {
      async authorize() {},
      async timeline() {
        return timeline;
      },
    },
    registry = registerEditingTools(new ToolRegistry(), authority);
  // Explicit unit source; real PostgreSQL qualification is a separate suite.
  const source: AgentContextSource = {
    async withSnapshot(_r, read) {
      return read({
        runId: id(6),
        projectId: id(2),
        timeline: snapshot,
        sourceSha256: contentHash(snapshot),
        analyses: [{ assetId: id(3), sourceSha256: "a".repeat(64), document: null }],
        tools: editingToolManifests().slice(0, 2),
        fonts: [],
        memory: null,
      });
    },
  };
  const context = await buildAgentContext(source, packagedPrompts(), {
    actorId: id(7),
    projectId: id(2),
    runId: id(6),
    expectedSourceSha256: contentHash(snapshot),
    prompt: { id: "agent-plan", version: "1.0.0" },
    creator: { request: "trim and split", preferences: "", creativity: "conservative" },
    budget: { contextWindow: 65536, responseMargin: 4096, toolMargin: 4096 },
  });
  assert(context.ok);
  const configuration: LoopConfigurationV1 = {
    schemaVersion: "1.0.0",
    creator: { request: "trim and split", preferences: "", creativity: "conservative" },
    requiredCapabilities: ["trim", "split", "render"],
    analysisRequirement: "none",
    limits: {
      maxIterations: 8,
      maxTools: 8,
      reservedTokens: 500000,
      reservedCostMicros: 10000,
      maxOutputTokens: 2048,
    },
  };
  const plan: EditPlanV1 = {
    schemaVersion: "1.0.0",
    projectId: id(2),
    timelineId: id(1),
    sourceSha256: contentHash(snapshot),
    coordinateSystem: "original_timeline_microseconds",
    goals: ["trim", "split"],
    targetDurationUs: durationUs,
    selectedMedia: [id(3)],
    segments: [{ assetId: id(3), startUs: "0", endUs: durationUs }],
    steps: [
      {
        id: "trim",
        tool: "editing.trim-video",
        version: "1.0.0",
        dependencies: [],
        clipId: id(5),
        startUs: "200000",
        endUs: "1800000",
        atUs: "0",
      },
      {
        id: "split",
        tool: "editing.split-video",
        version: "1.0.0",
        dependencies: ["trim"],
        clipId: id(5),
        startUs: "0",
        endUs: "0",
        atUs: "1000000",
      },
    ],
    provenance: {
      contextSha256: context.sha256,
      promptId: context.summary.promptId,
      promptVersion: context.summary.promptVersion,
      templateHash: context.summary.templateHash,
      dataAuthority: "untrusted_model_proposal",
    },
    stopCriteria: { afterSteps: 2, render: true, validateOutput: true },
  };
  return { snapshot, timeline, registry, context, configuration, plan };
}
test("US305 plan validation is pure, source-bound, sequential and frame-exact", async () => {
  const f = await fixture(),
    before = contentHash(f.timeline.toSnapshot());
  assert.deepEqual(
    validateEditPlan(f.plan, f.timeline, f.context, f.registry, f.configuration),
    f.plan,
  );
  assert.equal(contentHash(f.timeline.toSnapshot()), before);
  for (const change of [
    (p: EditPlanV1) => {
      p.projectId = id(99);
    },
    (p: EditPlanV1) => {
      p.timelineId = id(99);
    },
    (p: EditPlanV1) => {
      p.sourceSha256 = "b".repeat(64);
    },
    (p: EditPlanV1) => {
      p.provenance.contextSha256 = "b".repeat(64);
    },
    (p: EditPlanV1) => {
      p.selectedMedia = [id(99)];
    },
    (p: EditPlanV1) => {
      p.segments[0]!.endUs = "2000001";
    },
    (p: EditPlanV1) => {
      p.steps[1]!.dependencies = ["split"];
    },
    (p: EditPlanV1) => {
      p.steps[1]!.dependencies = [];
    },
    (p: EditPlanV1) => {
      p.steps[1]!.id = "trim";
    },
    (p: EditPlanV1) => {
      p.steps[0]!.clipId = id(99);
    },
    (p: EditPlanV1) => {
      p.steps[0]!.startUs = "200001";
    },
    (p: EditPlanV1) => {
      p.steps[1]!.atUs = "1900000";
    },
    (p: EditPlanV1) => {
      p.steps[0]!.atUs = "1";
    },
    (p: EditPlanV1) => {
      p.steps[0]!.tool = "editing.crop-video" as EditPlanV1["steps"][number]["tool"];
    },
    (p: EditPlanV1) => {
      p.steps[0]!.version = "2.0.0" as "1.0.0";
    },
  ]) {
    const p = structuredClone(f.plan);
    change(p);
    assert.throws(
      () => validateEditPlan(p, f.timeline, f.context, f.registry, f.configuration),
      PlanningError,
    );
  }
  assert.equal(contentHash(f.timeline.toSnapshot()), before);
});
test("US305 unavailable requested capabilities and unsupported composition resize are honest stops", async () => {
  const f = await fixture();
  for (const cap of ["captions", "remove_silences"] as const)
    assert.throws(
      () =>
        validateEditPlan(f.plan, f.timeline, f.context, f.registry, {
          ...f.configuration,
          requiredCapabilities: [cap],
        }),
      (e: unknown) => e instanceof PlanningError && e.code === "CAPABILITY_UNAVAILABLE",
    );
  const shortened = { ...f.plan, targetDurationUs: "1000000" };
  assert.throws(
    () => validateEditPlan(shortened, f.timeline, f.context, f.registry, f.configuration),
    (e: unknown) => e instanceof PlanningError && e.code === "CAPABILITY_UNAVAILABLE",
  );
  assert.throws(
    () =>
      validateEditPlan(f.plan, f.timeline, f.context, f.registry, {
        ...f.configuration,
        limits: { ...f.configuration.limits, maxTools: 1 },
      }),
    (e: unknown) => e instanceof PlanningError && e.code === "TOOL_BUDGET",
  );
});
type Fixture = Awaited<ReturnType<typeof fixture>>;
/** Validates one removal step against a context with measured silence evidence. */
function validateRemoval(
  f: Fixture,
  ranges: readonly { startUs: string; endUs: string }[],
  targetDurationUs: string,
  silence: readonly { startUs: string; endUs: string }[] = [],
  omitted = 0,
) {
  const facts = JSON.parse(f.context.serialized) as {
    authorizedTools: unknown[];
    untrustedData: { analysis: unknown[]; selection: { silence: unknown[] } };
    truncation: { silence: { omitted: number } };
  };
  facts.authorizedTools.push({
    name: "editing.remove-ranges",
    version: "1.0.0",
    manifestSha256: f.registry.lookup("editing.remove-ranges", "1.0.0").fingerprint,
  });
  facts.untrustedData.analysis = [
    {
      assetId: id(3),
      sections: {
        audio: {
          status: "measured",
          provenance: { analyzer: "ffmpeg-audio", analyzerVersion: "us204-v1" },
        },
      },
    },
  ];
  facts.untrustedData.selection.silence = silence.map((s) => ({ assetId: id(3), ...s }));
  facts.truncation.silence.omitted = omitted;
  const plan = {
    ...f.plan,
    schemaVersion: "1.2.0",
    targetDurationUs,
    steps: [
      {
        id: "remove",
        tool: "editing.remove-ranges",
        version: "1.0.0",
        dependencies: [],
        clipId: id(5),
        ranges: ranges.map((r) => ({ ...r, source: "filler" })),
        minimumClipUs: "200000",
      },
    ],
    stopCriteria: { ...f.plan.stopCriteria, afterSteps: 1 },
  };
  assert.deepEqual(
    validateEditPlan(
      plan,
      f.timeline,
      { ...f.context, serialized: JSON.stringify(facts) },
      f.registry,
      { ...f.configuration, requiredCapabilities: ["remove_ranges", "render"] },
    ),
    plan,
  );
}
test("US-401: no plan format has a component step, even when the context lists the tool", async () => {
  const f = await fixture();
  const facts = JSON.parse(f.context.serialized) as { authorizedTools: unknown[] };
  facts.authorizedTools.push({
    name: "editing.add-component",
    version: "1.0.0",
    manifestSha256: "a".repeat(64),
  });
  const context = { ...f.context, serialized: JSON.stringify(facts) },
    step = {
      id: "component",
      tool: "editing.add-component",
      version: "1.0.0",
      dependencies: [],
      clipId: id(5),
      name: "title",
      props: { text: "Hello" },
    };
  for (const schemaVersion of [f.plan.schemaVersion, "1.2.0"])
    for (const configuration of [
      f.configuration,
      { ...f.configuration, requiredCapabilities: ["remove_ranges" as const, "render" as const] },
    ])
      assert.throws(
        () =>
          validateEditPlan(
            {
              ...f.plan,
              schemaVersion,
              steps: [step],
              stopCriteria: { ...f.plan.stopCriteria, afterSteps: 1 },
            },
            f.timeline,
            context,
            f.registry,
            configuration,
          ),
        (e: unknown) => e instanceof PlanningError && e.code === "PLAN_INVALID",
      );
});
test("a removal past the silence evidence that fitted the context is refused, not assumed audible", async () => {
  const f = await fixture();
  const validate = (knownUntil: string, omitted: number) =>
    validateRemoval(
      f,
      [{ startUs: "1000000", endUs: "1400000" }],
      "1600000",
      [{ startUs: "0", endUs: knownUntil }],
      omitted,
    );
  validate("200000", 0);
  assert.throws(() => validate("200000", 1), SilenceRemovalRefused);
  // Evidence that reaches past the range decides it: here half of it is silent, not most.
  validate("1200000", 0);
  assert.throws(() => validate("1200001", 0), SilenceRemovalRefused);
});
test("QA-309-2: the duration tolerance follows the frame rounding of the source rate", async (t) => {
  const invalid = (e: unknown) => e instanceof PlanningError && e.code === "PLAN_INVALID";
  for (const [numerator, denominator] of [
    ["24000", "1001"],
    ["24", "1"],
    ["25", "1"],
    ["30000", "1001"],
    ["30", "1"],
    ["60000", "1001"],
    ["60", "1"],
  ] as const)
    await t.test(`${numerator}/${denominator}`, async () => {
      const rate = { numerator: BigInt(numerator), denominator: BigInt(denominator) },
        duration = frameTime((20n * rate.numerator) / rate.denominator, rate),
        frame = frameTime(1n, rate),
        f = await fixture({ numerator, denominator }, String(duration));
      let seed = 11,
        largest = 0;
      const random = (below: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % below;
      };
      for (let n = 0; n < 8; n++) {
        const ranges = Array.from({ length: n % 2 ? 5 : 1 }, (_, i) => {
          const start = 1_000_000 + i * 3_000_000 + random(900_000);
          return { startUs: String(start), endUs: String(start + 200_000 + random(700_000)) };
        });
        const requested = ranges.reduce((v, r) => v + BigInt(r.endUs) - BigInt(r.startUs), 0n),
          simulated = proposeRangeRemoval(f.timeline, {
            commandId: id(20),
            clipId: id(5),
            ranges: ranges.map((r) => ({
              startUs: BigInt(r.startUs),
              endUs: BigInt(r.endUs),
              source: "filler" as const,
            })),
            words: null,
            paddingUs: 0n,
            minimumClipUs: 200_000n,
            identify: (label) =>
              createUuidV7(0, createHash("sha256").update(label).digest().subarray(0, 10)),
          });
        assert.equal(simulated.type, "RemoveRanges");
        if (simulated.type !== "RemoveRanges") return;
        const removed = simulated.payload.removals.reduce(
            (v, r) => v + BigInt(r.endUs) - BigInt(r.startUs),
            0n,
          ),
          slack = frameTime(BigInt(ranges.length), rate);
        largest = Math.max(largest, Number(requested - removed) / Number(frame) / ranges.length);
        // The prompt's own arithmetic, the snapped result, and the edges of the tolerance.
        for (const target of [
          duration - requested,
          duration - removed,
          duration - requested - slack,
          duration - removed + slack,
        ])
          validateRemoval(f, ranges, String(target));
        for (const target of [duration - requested - slack - 1n, duration - removed + slack + 1n])
          assert.throws(() => validateRemoval(f, ranges, String(target)), invalid);
      }
      // 25 fps has an exact one-frame step; the others lose more than two frames on some cuts.
      assert.ok(numerator === "25" ? largest <= 2 : largest > 2 && largest <= 4, String(largest));
    });
});
test("a render proof has the renderer's frame count where the end was rounded up", async () => {
  // 20 frames at 30 fps end at 666,667 us, a third of a microsecond after the exact time.
  const f = await fixture({ numerator: "30", denominator: "1" }, "666667"),
    proof: AgentRenderProof = {
      schemaVersion: "1.0.0",
      jobId: id(9),
      artifactSha256: "a".repeat(64),
      inputSha256: "b".repeat(64),
      timelineSha256: contentHash(f.snapshot),
      renderVersion: "c".repeat(64),
      durationUs: "666667",
      videoFrames: 20,
      audioPresent: true,
      videoCodec: "h264",
      audioCodec: "aac",
      width: 320,
      height: 180,
      frameRate: { numerator: "30", denominator: "1" },
      validation: "render_worker_ffprobe_v1",
    };
  validateRenderProof(proof, f.timeline, id(9));
  assert.throws(
    () =>
      validateRenderProof({ ...proof, videoFrames: 21, durationUs: "700000" }, f.timeline, id(9)),
    PlanningError,
  );
});
test("render validation binds actual proof to job, timeline, frames, codecs and output clock", async () => {
  const f = await fixture();
  const proof: AgentRenderProof = {
    schemaVersion: "1.0.0",
    jobId: id(9),
    artifactSha256: "a".repeat(64),
    inputSha256: "b".repeat(64),
    timelineSha256: contentHash(f.snapshot),
    renderVersion: "c".repeat(64),
    durationUs: "2000000",
    videoFrames: 50,
    audioPresent: true,
    videoCodec: "h264",
    audioCodec: "aac",
    width: 320,
    height: 180,
    frameRate: { numerator: "25", denominator: "1" },
    validation: "render_worker_ffprobe_v1",
  };
  validateRenderProof(proof, f.timeline, id(9));
  for (const changed of [
    { ...proof, jobId: id(8) },
    { ...proof, videoFrames: 49 },
    { ...proof, durationUs: "1999999" },
    { ...proof, timelineSha256: "f".repeat(64) },
    { ...proof, width: 322 },
    { ...proof, audioCodec: null },
  ])
    assert.throws(() => validateRenderProof(changed, f.timeline, id(9)), PlanningError);
  // The API renders an agent run as final, which never exceeds 1080p.
  const snapshot = f.timeline.toSnapshot(),
    large = Timeline.restore({
      ...snapshot,
      composition: { ...snapshot.composition, width: 3840, height: 2160 },
    }),
    capped = {
      ...proof,
      timelineSha256: contentHash(large.toSnapshot()),
      width: 1920,
      height: 1080,
    };
  validateRenderProof(capped, large, id(9));
  assert.throws(
    () => validateRenderProof({ ...capped, width: 3840, height: 2160 }, large, id(9)),
    PlanningError,
  );
});
test("AgentRun v1 remains strict and unchanged while additive v1.1 identifies controlled decisions", async () => {
  const f = await fixture(),
    run = {
      schemaVersion: "1.0.0",
      id: id(6),
      projectId: id(2),
      state: "Pending",
      revision: 1,
      sequence: 1,
      checkpoint: 0,
      generation: 0,
      stopReason: null,
      createdAtMs: 1,
      updatedAtMs: 1,
      deadlineAtMs: 120001,
      source: { timelineId: id(1), stateSha256: contentHash(f.snapshot) },
      runtime: { driver: "infrastructure-v1", planner: "not_configured" },
    };
  assert(AgentRunV1Schema.safeParse(run).success);
  assert(AgentRunSchema.safeParse(run).success);
  const newer = {
    ...run,
    schemaVersion: "1.1.0",
    runtime: { driver: "controlled-loop-v1", planner: "replay_only" },
    planning: { schemaVersion: "1.0.0", stopReason: null, renderJobId: null, toolAttempts: 0 },
  };
  assert(!AgentRunV1Schema.safeParse(newer).success);
  assert(AgentRunSchema.safeParse(newer).success);
  const event = {
    schemaVersion: "1.0.0",
    id: id(10),
    runId: id(6),
    sequence: 1,
    revision: 1,
    state: "Pending",
    kind: "admitted",
    summary: "RUN_ADMITTED",
    atMs: 1,
    correlationId: id(11),
    requestCorrelationSha256: "a".repeat(64),
    stopReason: null,
    tool: null,
    tokens: null,
    tokenMeasurement: "not_applicable",
    decision: "no_llm",
  };
  assert(AgentStepEventV1Schema.safeParse(event).success);
  const current = { ...event, schemaVersion: "1.1.0", decision: "runtime", model: null };
  assert(!AgentStepEventV1Schema.safeParse(current).success);
  assert(AgentStepEventSchema.safeParse(current).success);
  assert.equal(event.decision, "no_llm");
});

test("US-309: a removal step publishes and exports exactly one RemoveRanges command", async () => {
  const f = await fixture(),
    receiptId = id(20),
    command = proposeRangeRemoval(f.timeline, {
      commandId: receiptId,
      clipId: id(5),
      ranges: [{ startUs: 400000n, endUs: 800000n, source: "filler" }],
      words: null,
      paddingUs: 0n,
      minimumClipUs: 200000n,
      identify: () => id(21),
    });
  assert.deepEqual(checkedStepCommands("editing.remove-ranges", receiptId, [command]), [command]);
  for (const [tool, commands] of [
    ["editing.trim-video", [command]],
    ["editing.select-highlights", [command]],
    ["editing.reframe-video", [command]],
    ["editing.remove-ranges", []],
    ["editing.remove-ranges", [command, { ...command, id: id(22) }]],
    ["editing.remove-ranges", [{ ...command, id: id(22) }]],
  ] as const)
    assert.throws(() => checkedStepCommands(tool, receiptId, commands));
  const replay = {
    mode: "apply_commands_to_original_snapshot_only",
    source: { timelineId: id(1), stateSha256: contentHash(f.snapshot) },
    commands: [
      {
        stepId: id(23),
        receiptId,
        basisSha256: "a".repeat(64),
        resultSha256: "b".repeat(64),
        commands: [command],
      },
    ],
    effects: "never_reexecute_tools",
  };
  assert.ok(AgentExportV1_1Schema.shape.replay.safeParse(replay).success);
  assert.ok(!AgentExportV1Schema.shape.replay.safeParse(replay).success);
});
