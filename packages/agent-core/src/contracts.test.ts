import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AgentRunListV1Schema,
  AgentRunV1Schema,
  AgentStepEventV1Schema,
  AgentStepV1Schema,
  AgentExportV1Schema,
  ModelAuditV1Schema,
} from "@editagent/schemas";
import type { Pool } from "pg";
import { PostgresAgentRuns } from "./postgres.js";
import { AgentError, assertRun, checkedUuid, type AgentRunView } from "./contracts.js";

const id = "018fe277-6ec0-7000-8000-218222000000";
test("failed and unconfirmed model calls retain configured identity without fabricated usage or private provider data", () => {
  const profile = {
    provider: "replay",
    modelId: "qualification-replay",
    modelVersion: "1.0.0",
    configurationVersion: "fixture-v1",
    profileSha256: "a".repeat(64),
    evidence: "synthetic_replay",
  };
  for (const outcome of ["running", "failed", "unconfirmed"]) {
    const audit = {
      callId: id,
      providerProfile: profile,
      ordinal: 0,
      requestSha256: "b".repeat(64),
      contextSha256: "c".repeat(64),
      promptId: "agent-plan",
      promptVersion: "1.0.0",
      templateHash: "d".repeat(64),
      outcome,
      reservation: { tokens: 10000, costMicros: 0 },
      receipt: null,
      failure: outcome === "running" ? null : "transport_unknown",
    };
    assert(ModelAuditV1Schema.safeParse(audit).success);
    assert(
      !ModelAuditV1Schema.safeParse({
        ...audit,
        providerProfile: { ...profile, endpoint: "private" },
      }).success,
    );
    assert(!ModelAuditV1Schema.safeParse({ ...audit, prompt: "private" }).success);
    // The purpose is closed, and a record from before it stays readable without one.
    for (const [purpose, valid] of [
      ["reading", true],
      ["warning", true],
      ["score", false],
      [null, false],
    ] as const)
      assert.equal(ModelAuditV1Schema.safeParse({ ...audit, purpose }).success, valid);
  }
});
const run: AgentRunView = {
  schemaVersion: "1.0.0",
  id,
  projectId: id,
  state: "Pending",
  revision: 1,
  sequence: 1,
  checkpoint: 0,
  generation: 0,
  stopReason: null,
  createdAtMs: 1,
  updatedAtMs: 1,
  deadlineAtMs: 120001,
  source: null,
  runtime: { driver: "infrastructure-v1", planner: "not_configured" },
};
test("sanitized export schema rejects raw tool calls, private text and unbounded receipts", () => {
  const page = {
    schemaVersion: "1.0.0",
    run,
    events: [],
    nextCursor: null,
    throughSequence: 0,
    replay: {
      mode: "apply_commands_to_original_snapshot_only",
      source: null,
      commands: [],
      effects: "never_reexecute_tools",
    },
  };
  assert.equal(AgentExportV1Schema.safeParse(page).success, true);
  assert.equal(
    AgentExportV1Schema.safeParse({ ...page, toolInput: { private: "data" } }).success,
    false,
  );
  const receipt = {
    stepId: id,
    receiptId: id,
    basisSha256: "a".repeat(64),
    resultSha256: "b".repeat(64),
    commands: [
      {
        schemaVersion: 1,
        id,
        timelineId: id,
        type: "AddCaption",
        payload: { text: "private transcript" },
      },
    ],
  };
  assert.equal(
    AgentExportV1Schema.safeParse({ ...page, replay: { ...page.replay, commands: [receipt] } })
      .success,
    false,
  );
  assert.equal(
    AgentExportV1Schema.safeParse({ ...page, events: Array(101).fill({}) }).success,
    false,
  );
});
test("versioned AgentRun schema bounds counters and forbids private payloads", () => {
  assert.deepEqual(assertRun(run), run);
  for (const patch of [
    { schemaVersion: "2.0.0" },
    { state: "invented" },
    { checkpoint: 65 },
    { revision: -1 },
    { sequence: 257 },
    { createdAtMs: 1.5 },
    { prompt: "private" },
    { runtime: { driver: "llm", planner: "configured" } },
  ])
    assert.equal(AgentRunV1Schema.safeParse({ ...run, ...patch }).success, false);
  assert.throws(() => assertRun({ ...run, checkpoint: 65 }), AgentError);
  assert.throws(() => checkedUuid("../../../private"), AgentError);
});
test("events and steps carry explicit unknown usage and allowlisted summaries only", () => {
  const tool = {
    name: "editing.trim-video",
    version: "1.0.0",
    inputSha256: "a".repeat(64),
    outputSha256: null,
    receiptId: id,
    outcome: "unconfirmed",
    durationMs: null,
    costMicros: null,
  };
  const event = {
    schemaVersion: "1.0.0",
    id,
    runId: id,
    sequence: 1,
    revision: 1,
    state: "Executing",
    kind: "tool_result",
    summary: "TOOL_FINISHED",
    atMs: 1,
    correlationId: id,
    requestCorrelationSha256: "a".repeat(64),
    stopReason: null,
    tool,
    tokens: null,
    tokenMeasurement: "not_applicable",
    decision: "no_llm",
  };
  assert.equal(AgentStepEventV1Schema.safeParse(event).success, true);
  for (const patch of [
    { summary: "raw private exception" },
    { tokens: 0 },
    { secret: "forbidden" },
    { tool: { ...tool, input: { private: "data" } } },
    { tool: { ...tool, name: "arbitrary.shell" } },
  ])
    assert.equal(AgentStepEventV1Schema.safeParse({ ...event, ...patch }).success, false);
  assert.equal(
    AgentStepV1Schema.safeParse({
      schemaVersion: "1.0.0",
      id,
      runId: id,
      ordinal: 0,
      receiptId: id,
      name: tool.name,
      version: tool.version,
      inputSha256: tool.inputSha256,
    }).success,
    true,
  );
});

test("run history checks membership before reading, bounds the page and reports older runs", async () => {
  const queries: { text: string; values: unknown[] | undefined }[] = [];
  let role: string | undefined = "viewer";
  const row = {
    id,
    project_id: id,
    state: "Failed",
    revision: 4,
    sequence: 4,
    checkpoint: 0,
    generation: 1,
    stop_reason: "PLANNER_NOT_CONFIGURED",
    source_timeline_id: null,
    source_sha256: null,
    created_at_ms: "1",
    updated_at_ms: "2",
    deadline_at_ms: "120001",
    runtime_driver: "infrastructure-v1",
    planning_stop_reason: null,
    tool_attempts: 0,
  };
  // Stands in for a loaded snapshot: any attempt to use it fails the list.
  Object.defineProperty(row, "source_snapshot", {
    enumerable: true,
    get() {
      throw new Error("the run list read a snapshot");
    },
  });
  const db = {
    async query(text: string, values?: unknown[]) {
      queries.push({ text, values });
      if (text.includes("project_memberships")) return { rows: role ? [{ role }] : [] };
      if (text.includes("FROM agent_runs")) return { rows: [row, row, row] };
      return { rows: [] };
    },
    release() {},
  };
  const runs = new PostgresAgentRuns({ connect: async () => db } as unknown as Pool);
  const page = await runs.list(id, id, 2);
  assert.ok(AgentRunListV1Schema.safeParse(page).success);
  assert.equal(page.runs.length, 2);
  assert.equal(page.hasMore, true);
  assert.doesNotMatch(JSON.stringify(page), /snapshot|admission/);
  const history = queries.find((query) => query.text.includes("FROM agent_runs"))!;
  assert.match(history.text, /WHERE r\.project_id=\$1 ORDER BY r\.created_at_ms DESC/);
  assert.deepEqual(history.values, [id, 3]);
  // The driver parses every selected jsonb column, so the snapshot must not be selected at all.
  assert.doesNotMatch(history.text, /\*|snapshot/);

  queries.length = 0;
  role = undefined;
  await assert.rejects(runs.list(id, id), { code: "not_found" });
  assert.ok(!queries.some((query) => query.text.includes("FROM agent_runs")));
  queries.length = 0;
  for (const limit of [0, 101, 1.5, Number.NaN])
    await assert.rejects(runs.list(id, id, limit), { code: "invalid_input" });
  await assert.rejects(runs.list(id, id, 2, "1; DROP TABLE agent_runs"), {
    code: "invalid_input",
  });
  assert.deepEqual(queries, []);
});

test("an older history page starts after a run of the same project", async () => {
  const queries: { text: string; values: unknown[] | undefined }[] = [];
  let member = true;
  let anchored = true;
  const db = {
    async query(text: string, values?: unknown[]) {
      queries.push({ text, values });
      if (text.includes("project_memberships")) return { rows: member ? [{ role: "viewer" }] : [] };
      if (text.startsWith("SELECT created_at_ms"))
        return { rows: anchored ? [{ created_at_ms: "7" }] : [] };
      return { rows: [] };
    },
    release() {},
  };
  const runs = new PostgresAgentRuns({ connect: async () => db } as unknown as Pool);
  const reads = () => queries.filter((query) => query.text.includes("FROM agent_runs"));
  assert.deepEqual(await runs.list(id, id, 2, id), {
    schemaVersion: "1.0.0",
    runs: [],
    hasMore: false,
  });
  const [anchor, history] = reads();
  // The anchor is looked up in this project only.
  assert.match(anchor!.text, /WHERE id=\$1 AND project_id=\$2$/);
  assert.match(
    history!.text,
    /WHERE r\.project_id=\$1 AND \(r\.created_at_ms,r\.id\)<\(\$3::bigint,\$4::uuid\) ORDER BY/,
  );
  assert.deepEqual(history!.values, [id, 3, "7", id]);

  queries.length = 0;
  anchored = false;
  await assert.rejects(runs.list(id, id, 2, id), { code: "invalid_input" });
  assert.equal(reads().length, 1);
  queries.length = 0;
  member = false;
  await assert.rejects(runs.list(id, id, 2, id), { code: "not_found" });
  assert.deepEqual(reads(), []);
});
