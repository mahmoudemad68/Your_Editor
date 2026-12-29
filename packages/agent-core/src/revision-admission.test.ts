/** US-415: how a revision request becomes a run, on a scripted database. The real one is covered by
 * `agent-runs.integration.test.ts` in CI. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { contentHash } from "@editagent/tool-sdk";
import type { LoopConfiguration } from "@editagent/schemas";
import { PostgresAgentRuns } from "./postgres.js";
import { createControlledReplayPermit } from "./qualification.js";
import { revisionConfiguration } from "./revision.js";
import { id, owner, persisted, project, timelineId, world } from "./fixtures/loop-world.test.js";

const { snapshot } = world({}, persisted()),
  stateSha256 = contentHash(snapshot),
  request = "Remove the part about pricing",
  revision = { request, creativity: "balanced" } as const,
  body = { idempotencyKey: "revision-request-0001", timelineId, stateSha256, revision };

function admission({
  planner = true,
  permitted = true,
  role = "editor" as string | null,
  existing = undefined as LoopConfiguration | null | undefined,
} = {}) {
  const queries: { text: string; values: readonly unknown[] }[] = [];
  const row = {
    id: id(90),
    project_id: project,
    state: "Pending",
    revision: 0,
    sequence: 0,
    checkpoint: 0,
    generation: 0,
    stop_reason: null,
    source_timeline_id: timelineId,
    source_sha256: stateSha256,
    created_at_ms: "1",
    updated_at_ms: "1",
    deadline_at_ms: "120001",
    correlation_id: id(93),
    request_correlation_sha256: "d".repeat(64),
    runtime_driver: "infrastructure-v1",
    planning_stop_reason: null,
    tool_attempts: 0,
  };
  const answer = (text: string, values: readonly unknown[]): unknown[] => {
    if (text.includes("project_memberships")) return role ? [{ role }] : [];
    if (text.includes("AND admission_key=$3")) return existing === undefined ? [] : [{ ...row }];
    if (text.startsWith("SELECT configuration FROM agent_loop_sessions"))
      return existing ? [{ configuration: existing }] : [];
    if (text.includes("FROM editing_timelines"))
      return values[0] === timelineId && values[1] === project
        ? [{ snapshot, state_sha256: stateSha256 }]
        : [];
    if (text.includes("INSERT INTO agent_runs")) return [{ ...row }];
    if (text.endsWith("AS now")) return [{ now: "2" }];
    return [];
  };
  const db = {
    async query(text: string, values: readonly unknown[] = []) {
      queries.push({ text, values });
      const rows = answer(text, values);
      return { rows, rowCount: rows.length };
    },
    release() {},
  };
  const permit = createControlledReplayPermit({
    nodeEnvironment: "test",
    runtime: "development",
    qualification: "isolated-v1",
  });
  const runs = new PostgresAgentRuns(
    { connect: async () => db } as unknown as Pool,
    permitted ? permit : undefined,
    planner ? { profileSha256: "c".repeat(64) } : undefined,
  );
  return {
    start: (input: unknown = body, target = project) => runs.start(owner, target, input, "trace"),
    writes: () => queries.filter((q) => /^\s*(INSERT|UPDATE|DELETE)/.test(q.text)),
    committed: () => queries.some((q) => q.text === "COMMIT"),
    session: () => queries.find((q) => q.text.includes("INSERT INTO agent_loop_sessions")),
  };
}

test("a revision opens a controlled run with the fixed limits and nothing from the request but its text and level", async () => {
  const a = admission(),
    run = await a.start();
  assert.equal(run.state, "Pending");
  const [, configuration, profile] = a.session()!.values;
  assert.deepEqual(JSON.parse(configuration as string), revisionConfiguration(revision));
  assert.equal(profile, "c".repeat(64));
  assert.equal(a.committed(), true);
});

test("without a planner a revision is refused and its text is not stored", async () => {
  const a = admission({ planner: false });
  await assert.rejects(a.start(), { code: "planner_not_configured" });
  assert.deepEqual([a.writes(), a.committed()], [[], false]);
  // A run that asks for no revision is admitted as before.
  const { revision: _, ...plain } = body;
  const b = admission({ planner: false });
  await b.start(plain);
  assert.deepEqual([b.session(), b.committed()], [undefined, true]);
});

test("a planner without the replay permit cannot open a controlled run", async () => {
  const a = admission({ permitted: false });
  await assert.rejects(a.start(), { code: "forbidden" });
  assert.equal(a.committed(), false);
});

test("a revision needs a member who may edit, a timeline of this project and its current state", async () => {
  for (const [code, setup, input, target] of [
    // No membership says the same as no project, also when there is no planner.
    ["not_found", { role: null }, body, project],
    ["not_found", { role: null, planner: false }, body, project],
    ["forbidden", { role: "viewer" }, body, project],
    ["not_found", {}, body, id(91)],
    ["not_found", {}, { ...body, timelineId: id(92) }, project],
    ["conflict", {}, { ...body, stateSha256: "0".repeat(64) }, project],
  ] as const) {
    const a = admission(setup);
    await assert.rejects(a.start(input, target), { code });
    assert.deepEqual([a.writes(), a.committed()], [[], false]);
  }
});

test("an idempotency key stands for one request", async () => {
  const same = admission({ existing: revisionConfiguration(revision) });
  assert.equal((await same.start()).id, id(90));
  assert.deepEqual(same.writes(), []);
  for (const other of [
    { ...revision, request: "Remove everything" },
    { ...revision, creativity: "creative" as const },
  ])
    await assert.rejects(admission({ existing: revisionConfiguration(other) }).start(), {
      code: "conflict",
    });
  // Neither does a run without a revision answer for one with it, or the other way round.
  await assert.rejects(admission({ existing: null }).start(), { code: "conflict" });
  const { revision: _, ...plain } = body;
  await assert.rejects(admission({ existing: revisionConfiguration(revision) }).start(plain), {
    code: "conflict",
  });
});

test("an accepted request is stored as it was written, hidden characters included", async () => {
  // The stored text is the evidence of what was sent. The model gets its visible part.
  for (const written of [
    "Louder music\u{e0067}\u{e006f}",
    "می\u200cخواهم آرام باشد",
    "\u200f٥٠%",
  ]) {
    const a = admission();
    await a.start({ ...body, revision: { ...revision, request: written } });
    const { creator } = JSON.parse(a.session()!.values[1] as string) as LoopConfiguration;
    assert.equal(creator.request, written);
  }
});

test("a revision body has exactly its known fields", async () => {
  const { stateSha256: _, ...unversioned } = body;
  for (const input of [
    unversioned,
    { idempotencyKey: body.idempotencyKey, revision },
    { ...body, tools: ["editing.delete-range"] },
    { ...body, revision: null },
    { ...body, revision: { ...revision, request: "" } },
    // Text that shows nothing is no instruction, whatever it is made of.
    ...["\u200e \u061c", "\u{e0067}\u{e006f}", "\u00ad\u00ad", "\u064e\u0651", "\u3164"].map(
      (blank) => ({ ...body, revision: { ...revision, request: blank } }),
    ),
    { ...body, revision: { ...revision, request: "x".repeat(1001) } },
    { ...body, revision: { ...revision, creativity: "unlimited" } },
    { ...body, revision: { ...revision, projectId: id(91) } },
    { ...body, revision: { ...revision, limits: { maxTools: 100 } } },
  ]) {
    const a = admission();
    await assert.rejects(a.start(input), { code: "invalid_input" });
    assert.deepEqual(a.writes(), []);
  }
});
