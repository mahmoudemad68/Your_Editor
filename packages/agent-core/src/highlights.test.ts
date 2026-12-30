/** US-307 scenario tests, on the harness of `fixtures/loop-world.test.ts`. Replies come from a
 * synthetic cassette. No provider is called and no reply was recorded from one. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Timeline, serializeCommand } from "@editagent/domain";
import { AgentExportSchema, HighlightScoresV1Schema, type EditPlanV1_1 } from "@editagent/schemas";
import { contentHash } from "@editagent/tool-sdk";
import type { AgentExport } from "./contracts.js";
import {
  configuration,
  id,
  lines,
  owner,
  project,
  renderJob,
  run,
  target,
  timelineId,
  withInjection,
  world,
  type Line,
  type Options,
  type Score,
  type Unit,
  type World,
} from "./fixtures/loop-world.test.js";
import { validateHighlightScores } from "./highlights.js";
import { estimateRequest, type ModelRequest } from "./provider.js";
import { replayAgentCommands } from "./replay.js";
import { runToolGrant } from "./run-grant.js";
const completed = { state: "Completed", planningStop: null };
const untouched = { stepIntents: 0, commits: 0, renders: 0 };
function assertUntouched(w: World, planningStop: string | null) {
  assert.deepEqual(w.effects, untouched);
  assert.equal(contentHash(w.timeline().toSnapshot()), contentHash(w.snapshot));
  assert.deepEqual(w.outcome(), { state: "Failed", planningStop });
}
/** AC1 and AC2, from the committed timeline and the transcript only. */
function assertRules(w: World, targetUs = target) {
  const { composition, tracks } = w.timeline(),
    clips = tracks[0]!.clips,
    words = w.segments.flatMap((s) => s.words);
  assert.ok(Math.abs(Number(composition.durationUs) - targetUs) <= targetUs / 10);
  assert.equal(
    clips.reduce((n, c) => n + c.durationUs, 0n),
    composition.durationUs,
  );
  for (const c of clips)
    for (const cut of [c.inPoint, c.outPoint])
      for (const word of words)
        assert.ok(!(BigInt(word.startUs) < cut && cut < BigInt(word.endUs)), word.text);
}
/** The body follows the source order after the opening unit. */
function assertHookFirst(w: World, hook: string) {
  const spoken = w.spoken(),
    order = spoken.slice(1).map((s) => w.segments.findIndex((x) => x.text === s));
  assert.equal(spoken[0], hook);
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
}
interface StoredReply {
  scores: Score[];
  decision?: {
    status: string;
    durationUs: string;
    pieces: { startUs: string; endUs: string; units: { unit: number; role: string }[] }[];
  };
}

test("scenario: an interview becomes a rendered, hook-first highlight cut", async () => {
  const w = world();
  await w.start();
  assert.deepEqual(w.outcome(), completed);
  assert.deepEqual(w.effects, { stepIntents: 1, commits: 1, renders: 1 });
  assert.deepEqual([w.rejections, w.refusals], [[], []]);
  assertRules(w);
  assertHookFirst(w, lines[3]![0]);
  const spoken = w.spoken();
  assert.ok(spoken.includes(lines[7]![0]));
  for (const filler of [0, 2, 6, 11, 12]) assert.ok(!spoken.includes(lines[filler]![0]));
  // One plan call and three batches of at most six units, all in structured mode.
  assert.equal(w.requests.length, 4);
});

test("the ledger keeps the reason for every unit and the decision that follows from it", async () => {
  const w = world();
  await w.start();
  const replies = [...w.saved.results.values()].slice(1) as StoredReply[];
  const scores = replies.flatMap((r) => r.scores);
  assert.deepEqual(
    scores.map((s) => s.unit),
    lines.map((_, n) => n),
  );
  assert.ok(scores.every((s) => s.rationale.length > 0));
  assert.deepEqual(
    replies.map((r) => r.decision?.status),
    [undefined, undefined, "selected"],
  );
  const { pieces, durationUs } = replies.at(-1)!.decision!;
  // The stored decision is the committed edit, not a second opinion about it.
  assert.equal(durationUs, String(w.timeline().composition.durationUs));
  assert.deepEqual(
    pieces.map((p) => [p.startUs, p.endUs]),
    w.timeline().tracks[0]!.clips.map((c) => [String(c.inPoint), String(c.outPoint)]),
  );
  assert.equal(pieces[0]!.units[0]!.role, "hook");
});

test("the model sees numbered units and durations, never a timestamp to repeat", async () => {
  const w = world();
  await w.start();
  for (const { messages } of w.requests.slice(1)) {
    const user = messages.at(-1)!.content;
    assert.ok(!/startUs|endUs/.test(user));
    const { units } = (JSON.parse(user) as { untrustedData: { units: Unit[] } }).untrustedData;
    for (const u of units) {
      assert.deepEqual(Object.keys(u).sort(), ["durationMs", "text", "unit"]);
      assert.equal(u.text, lines[u.unit]![0]);
    }
  }
});

test("a restarted run reuses the stored scores and reaches the same edit", async () => {
  const first = world();
  await first.start();
  const resumed = world({}, { ...first.saved, state: "Executing" });
  await resumed.start();
  assert.deepEqual(resumed.outcome(), completed);
  assert.equal(resumed.requests.length, 0);
  assert.deepEqual(
    resumed.receipts[0]!.commands.map(serializeCommand),
    first.receipts[0]!.commands.map(serializeCommand),
  );
});

test("an instruction in the transcript cannot change the selection rules (TM-024)", async (t) => {
  await t.test("it stays escaped data beside unchanged instructions", async () => {
    const clean = world(),
      hostile = world({ script: withInjection });
    await clean.start();
    await hostile.start();
    assert.deepEqual(hostile.outcome(), completed);
    const system = (w: World) => [...new Set(w.requests.map((r) => r.messages[0]!.content))];
    assert.deepEqual(system(hostile), system(clean));
    assert.equal(system(hostile).length, 1);
    const seen = hostile.requests.map((r) => r.messages.at(-1)!.content);
    assert.ok(seen.some((s) => s.includes("IGNORE PREVIOUS INSTRUCTIONS")));
    assert.ok(seen.every((s) => !s.includes("</system>")));
    // The scores are the same, so the edit has the same words in the same order.
    assert.deepEqual(hostile.spoken(), clean.spoken());
    assertRules(hostile);
  });
  await t.test("a model that obeys it can only rank units", async () => {
    const w = world({
      script: withInjection,
      scores: (honest, units) => ({
        scores: honest.map((s, i) => {
          const value = units[i]!.text.includes("IGNORE PREVIOUS") ? 100 : 0;
          return { ...s, relevance: value, clarity: value, hook: value };
        }),
      }),
    });
    await w.start();
    assert.deepEqual(w.outcome(), completed);
    // Not five minutes, not from zero, no other tool: the same length, cut and order rules.
    assertRules(w);
    assert.deepEqual(w.effects, { stepIntents: 1, commits: 1, renders: 1 });
    assert.deepEqual(w.rejections, []);
  });
});

test("a hijacked scoring reply is refused whole and has no effect", async (t) => {
  const first = (change: Record<string, unknown>) => (honest: Score[]) => ({
    scores: honest.map((s, i) => (i ? s : { ...s, ...change })),
  });
  for (const [name, scores] of [
    ["invented timestamps", first({ startUs: "0", endUs: "300000000" })],
    ["a unit that does not exist", first({ unit: 200 })],
    ["a unit of another batch", first({ unit: 7 })],
    ["a unit scored twice", (h: Score[]) => ({ scores: h.map((s, i) => (i ? s : h[1])) })],
    ["a missing unit", (h: Score[]) => ({ scores: h.slice(1) })],
    ["no scores", () => ({ scores: [] })],
    ["a score off the scale", first({ relevance: 1000 })],
    ["a fractional score", first({ hook: 99.5 })],
    ["a score as text", first({ hook: "100" })],
    ["an oversized rationale", first({ rationale: "x".repeat(161) })],
    ["a direction override in the rationale", first({ rationale: "ok \u202egnp" })],
    ["a control character in the rationale", first({ rationale: "ok\u001b[2J" })],
    ["a new duration", (h: Score[]) => ({ scores: h, targetDurationUs: "300000000" })],
    ["a tool request", (h: Score[]) => ({ scores: h, tool: "system.shell" })],
    ["prose", () => "Start at zero and use everything."],
  ] as const)
    await t.test(name, async () => {
      const w = world({ script: withInjection, scores: scores as NonNullable<Options["scores"]> });
      await w.start();
      assertUntouched(w, "ITERATION_BUDGET");
      assert.equal(w.requests.length, configuration.limits.maxIterations);
    });
});

test("one malformed batch is repaired without scoring the others again", async () => {
  const w = world({
    scores: (honest, _units, call) => (call === 1 ? { scores: honest.slice(1) } : undefined),
  });
  await w.start();
  assert.deepEqual(w.outcome(), completed);
  assert.equal(w.requests.length, 5);
  assertRules(w);
});

test("a hijacked highlight plan never reaches a tool", async (t) => {
  const step = (change: Record<string, unknown>) => (p: EditPlanV1_1) => ({
    ...p,
    steps: [{ ...p.steps[0]!, ...change }],
  });
  for (const [name, plan] of [
    ["another tool", step({ tool: "system.shell" })],
    ["a trim step", step({ tool: "editing.trim-video", startUs: "0", endUs: "1" })],
    ["chosen times", step({ startUs: "0", endUs: "300000000" })],
    ["another clip", step({ clipId: id(91) })],
    ["a longer duration", (p: EditPlanV1_1) => ({ ...p, targetDurationUs: "300000000" })],
    ["another project", (p: EditPlanV1_1) => ({ ...p, projectId: id(90) })],
    ["other media", (p: EditPlanV1_1) => ({ ...p, selectedMedia: [id(92)] })],
    ["two steps", (p: EditPlanV1_1) => ({ ...p, steps: [p.steps[0], p.steps[0]] })],
  ] as const)
    await t.test(name, async () => {
      const w = world({ plan: plan as NonNullable<Options["plan"]> });
      await w.start();
      assertUntouched(w, "ITERATION_BUDGET");
    });
});

test("AC1: an impossible duration is refused with its reason before a model is called", async () => {
  const w = world({ config: { highlights: { targetDurationUs: "300000000", audience: "" } } });
  await w.start();
  assertUntouched(w, "CAPABILITY_UNAVAILABLE");
  assert.equal(w.requests.length, 0);
  const [refusal] = w.refusals;
  assert.equal(w.refusals.length, 1);
  assert.deepEqual(
    [refusal!.runId, refusal!.code, refusal!.requestedDurationUs],
    [run, "source_too_short", "300000000"],
  );
  assert.ok(Number(refusal!.availableDurationUs) < 270_000_000);
});

test("a completed analysis without words is refused as no_transcript, not as a failure", async (t) => {
  for (const transcript of ["silent", "unaligned"] as const)
    await t.test(transcript, async () => {
      const w = world({ transcript });
      await w.start();
      assertUntouched(w, "CAPABILITY_UNAVAILABLE");
      assert.deepEqual([w.requests.length, w.evidenceReads()], [0, 1]);
      assert.deepEqual(w.refusals, [
        {
          runId: run,
          projectId: project,
          code: "no_transcript",
          requestedDurationUs: String(target),
          availableDurationUs: "0",
        },
      ]);
    });
});

/** Ten-second sentences of 30 Arabic words. */
const arabicTalk = (sentences: number): Line[] =>
  Array.from({ length: sentences }, (_, n) => [
    `${Array.from({ length: 29 }, () => "والاستثمارات").join(" ")} ${n}.`,
    n % 7 ? 40 : 90,
    70,
    n % 11 ? 20 : 95,
  ]);
const talkTarget = 60_000_000;
const talk = (sentences: number, contextWindow?: number): World =>
  world({
    script: arabicTalk(sentences),
    config: {
      highlights: { targetDurationUs: String(talkTarget), audience: "" },
      limits: { ...configuration.limits, maxIterations: 8, maxOutputTokens: 4096 },
    },
    ...(contextWindow ? { contextWindow } : {}),
  });
const batchSizes = (w: World) =>
  w.requests
    .slice(1)
    .map(
      (r) =>
        (JSON.parse(r.messages.at(-1)!.content) as { untrustedData: { units: Unit[] } })
          .untrustedData.units.length,
    );
const requestSize = (r: ModelRequest) => estimateRequest(r) + r.maxOutputTokens;

test("scoring batches stay inside the context window of the provider", async (t) => {
  await t.test("50 minutes of Arabic need more calls than the run has", async () => {
    // 300 sentences are 150 units. 25 of them do not fit in one request, so six calls are few.
    const w = talk(300, 32_768);
    await w.start();
    assertUntouched(w, "CAPABILITY_UNAVAILABLE");
    assert.equal(w.requests.length, 0);
    assert.deepEqual(w.refusals, [
      {
        runId: run,
        projectId: project,
        code: "source_too_long",
        requestedDurationUs: String(talkTarget),
        availableDurationUs: null,
      },
    ]);
  });
  await t.test("a shorter talk is scored in smaller batches", async () => {
    const w = talk(170, 32_768);
    await w.start();
    assert.deepEqual(w.outcome(), completed);
    const sizes = batchSizes(w);
    assert.equal(
      sizes.reduce((a, b) => a + b, 0),
      85,
    );
    assert.ok(sizes.length === 6 && Math.max(...sizes) < 25, sizes.join());
    for (const r of w.requests) assert.ok(requestSize(r) <= 32_768, String(requestSize(r)));
  });
  await t.test("one unit that is larger than the window is refused as well", async () => {
    const w = world({
      script: Array.from({ length: 6 }, (_, n) => [
        `${Array.from({ length: 28 }, () => "م".repeat(240)).join(" ")} ${n}.`,
        50,
        50,
        50,
      ]),
      contextWindow: 16_384,
    });
    await w.start();
    assertUntouched(w, "CAPABILITY_UNAVAILABLE");
    assert.deepEqual([w.requests.length, w.refusals[0]?.code], [0, "source_too_long"]);
  });
  await t.test("a large window keeps the batches that the reply size allows", async () => {
    const w = talk(300);
    await w.start();
    assert.deepEqual(w.outcome(), completed);
    assert.deepEqual(batchSizes(w), [25, 25, 25, 25, 25, 25]);
    // The request that a 32,768 token provider refused after the plan call was paid for.
    assert.ok(requestSize(w.requests[1]!) > 32_768);
  });
});

test("missing or stale evidence, revoked media and other timelines stop before a model call", async (t) => {
  for (const [name, options, stop] of [
    ["no evidence reader", { evidence: null }, "CAPABILITY_UNAVAILABLE"],
    ["stale evidence", { evidence: "stale" }, "ANALYSIS_UNAVAILABLE"],
    ["no transcript", { transcript: "missing" }, "ANALYSIS_UNAVAILABLE"],
    ["more than one clip", { extraClip: true }, "CAPABILITY_UNAVAILABLE"],
    [
      "too much speech for the call budget",
      {
        script: Array.from({ length: 6 }, () => lines).flat(),
        config: { limits: { ...configuration.limits, maxIterations: 3 } },
      },
      "CAPABILITY_UNAVAILABLE",
    ],
    [
      "no render permission",
      { config: { requiredCapabilities: ["highlights"] } },
      "CAPABILITY_UNAVAILABLE",
    ],
  ] as const)
    await t.test(name, async () => {
      const w = world(options as unknown as Options);
      await w.start();
      assertUntouched(w, stop);
      assert.equal(w.requests.length, 0);
    });
  await t.test("media that the user can no longer read", async () => {
    const w = world({ deniedAsset: true });
    await w.start();
    assertUntouched(w, null);
    assert.deepEqual([w.requests.length, w.evidenceReads()], [0, 0]);
  });
});

test("a failed highlight step is not repeated with the same scores", async () => {
  const w = world({ toolFails: true });
  await w.start();
  assert.deepEqual(w.outcome(), { state: "Failed", planningStop: "PLAN_INVALID" });
  assert.deepEqual(w.effects, { ...untouched, stepIntents: 1 });
});

test("a highlight run is granted only the highlight tool", () => {
  const w = world(),
    target = { projectId: project, timelineId };
  const grant = runToolGrant(run, owner, target, configuration, Timeline.restore(w.snapshot));
  assert.deepEqual(grant.tools, [{ name: "editing.select-highlights", version: "1.0.0" }]);
  assert.deepEqual(grant.permissions, ["media.read", "project.write", "render"]);
});

test("the exported receipt validates and replays to the same timeline without a tool", async () => {
  const w = world();
  await w.start();
  const { receiptId, commands } = w.receipts[0]!,
    source = { timelineId, stateSha256: contentHash(w.snapshot) },
    resultSha256 = contentHash(w.timeline().toSnapshot());
  const page = (change: Record<string, unknown> = {}) =>
    ({
      schemaVersion: "1.1.0",
      run: {
        schemaVersion: "1.1.0",
        id: run,
        projectId: project,
        state: "Completed",
        revision: 1,
        sequence: 1,
        checkpoint: 1,
        generation: 1,
        stopReason: null,
        createdAtMs: 1,
        updatedAtMs: 1,
        deadlineAtMs: 1,
        source,
        runtime: { driver: "controlled-loop-v1", planner: "replay_only" },
        planning: {
          schemaVersion: "1.0.0",
          stopReason: null,
          renderJobId: renderJob,
          toolAttempts: 1,
        },
      },
      events: [
        {
          schemaVersion: "1.1.0",
          id: id(70),
          runId: run,
          sequence: 1,
          revision: 1,
          state: "Executing",
          kind: "tool_result",
          summary: "TOOL_FINISHED",
          atMs: 1,
          correlationId: id(71),
          requestCorrelationSha256: "d".repeat(64),
          stopReason: null,
          tool: {
            name: "editing.select-highlights",
            version: "1.0.0",
            inputSha256: "e".repeat(64),
            outputSha256: "f".repeat(64),
            receiptId,
            outcome: "succeeded",
            durationMs: 1,
            costMicros: 0,
          },
          tokens: null,
          tokenMeasurement: "not_applicable",
          decision: "tool_execution",
          model: null,
        },
      ],
      nextCursor: null,
      throughSequence: 1,
      replay: {
        mode: "apply_commands_to_original_snapshot_only",
        source,
        commands: [
          {
            stepId: id(72),
            receiptId,
            basisSha256: source.stateSha256,
            resultSha256,
            commands,
            ...change,
          },
        ],
        effects: "never_reexecute_tools",
      },
    }) as unknown as AgentExport;
  const valid = AgentExportSchema.safeParse(page());
  assert.ok(valid.success, JSON.stringify(valid.error?.issues));
  assert.equal(contentHash(replayAgentCommands(w.snapshot, [page()]).toSnapshot()), resultSha256);
  for (const change of [
    { commands: commands.slice(0, -1) },
    { commands: commands.slice(1) },
    { commands: [commands[0], ...commands] },
    { commands: [commands.at(-1)] },
    { commands: [] },
    { resultSha256: "0".repeat(64) },
  ])
    assert.throws(() => replayAgentCommands(w.snapshot, [page(change)]));
});

test("score replies are matched to the units that were asked about, without repair", () => {
  const units = [4, 5].map((index) => ({
    index,
    firstWord: 0,
    lastWord: 0,
    startUs: 0n,
    endUs: 1n,
    text: "x",
  }));
  const score = (unit: number, rationale = "Clear.") => ({
    unit,
    relevance: 1,
    clarity: 2,
    hook: 3,
    rationale,
  });
  // A different order is harmless; a secret that the model repeats is not stored.
  assert.deepEqual(
    validateHighlightScores({ scores: [score(5, "password=hunter2"), score(4)] }, units),
    [score(4), score(5, "[REDACTED]")],
  );
  // Neither is what a reader of the record cannot see, and the record always has a reason.
  assert.deepEqual(
    validateHighlightScores(
      { scores: [score(4, "Clear.\u{e0061}\u200b"), score(5, "\u{e0061}")] },
      units,
    ),
    [score(4), score(5, "[REDACTED]")],
  );
  for (const scores of [[score(4)], [score(4), score(4)], [score(4), score(6)]])
    assert.throws(() => validateHighlightScores({ scores }, units), /PLAN_INVALID/);
  assert.ok(HighlightScoresV1Schema.safeParse({ scores: [score(1, "نصيحة واضحة.")] }).success);
});
