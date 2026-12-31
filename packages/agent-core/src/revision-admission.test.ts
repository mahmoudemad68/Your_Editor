/** US-415 and the target of a run: how a request becomes a run, on a scripted database. The real one is covered by
 * `agent-loop*.integration.test.ts` in CI. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { contentHash } from "@editagent/tool-sdk";
import type { LoopConfiguration, RunTarget } from "@editagent/schemas";
import { configuredPlanner, type ConfiguredPlanner } from "./planner.js";
import { PostgresAgentRuns } from "./postgres.js";
import { createControlledReplayPermit } from "./qualification.js";
import { revisionConfiguration } from "./revision.js";
import { targetedConfiguration } from "./short-form.js";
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
  target = null as RunTarget | null,
  configured = undefined as ConfiguredPlanner | undefined,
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
    target_platform: target?.platform ?? null,
    target_duration_us: target?.durationUs ?? null,
    target_music_mood: target?.musicMood ?? null,
    target_broll: target?.broll ?? null,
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
    configured?.permit ?? (permitted ? permit : undefined),
    configured ?? (planner ? { profileSha256: "c".repeat(64) } : undefined),
  );
  return {
    runs,
    start: (input: unknown = body, target = project) => runs.start(owner, target, input, "trace"),
    writes: () => queries.filter((q) => /^\s*(INSERT|UPDATE|DELETE)/.test(q.text)),
    run: () => queries.find((q) => q.text.includes("INSERT INTO agent_runs")),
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

const target: RunTarget = { platform: "tiktok", durationUs: "45000000" },
  { revision: _revision, ...editing } = body,
  asked = { ...editing, targetPlatform: target.platform, targetDurationUs: target.durationUs };

test("QA-PRELLM-R3-2: a run keeps the platform and the length that the creator set", async () => {
  const a = admission({ target });
  await a.start(asked);
  assert.deepEqual(a.run()!.values.slice(-4), ["tiktok", "45000000", null, null]);
  assert.equal(a.committed(), true);
  // Without them the run is stored as before.
  const plain = admission();
  await plain.start(editing);
  assert.deepEqual(plain.run()!.values.slice(-4), [null, null, null, null]);
  // A length above the cap is a request that the run answers. The bounds are one second and one hour.
  for (const targetDurationUs of ["1000000", "61000000", "3600000000"]) {
    const b = admission();
    await b.start({ ...asked, targetDurationUs });
    assert.equal(b.run()!.values.at(-3), targetDurationUs);
  }
});

test("QA-PRELLM-R3-2: a target is one supported platform with whole seconds, for a timeline", async () => {
  const { targetPlatform: _platform, ...noPlatform } = asked,
    { targetDurationUs: _duration, ...noDuration } = asked,
    { timelineId: _timeline, ...noTimeline } = asked,
    { idempotencyKey, targetPlatform, targetDurationUs } = asked;
  for (const input of [
    noTimeline,
    { idempotencyKey, targetPlatform, targetDurationUs },
    { ...asked, revision },
    { ...asked, target },
    // Half of a pair is no short-form request where it cannot be one.
    { idempotencyKey, targetPlatform },
    { ...noDuration, revision },
    ...["TikTok", "vimeo", "", 1, ["tiktok"], "__proto__"].map((x) => ({
      ...asked,
      targetPlatform: x,
    })),
    ...[
      "0",
      "-45000000",
      "+45000000",
      "045000000",
      "45",
      "45500000",
      "45000001",
      "45000000.0",
      "4.5e7",
      " 45000000",
      "45000000\n",
      "٤٥٠٠٠٠٠٠",
      "3601000000",
      "9999000000",
      "10000000000",
      "",
      45_000_000,
    ].map((x) => ({ ...asked, targetDurationUs: x })),
  ]) {
    const a = admission();
    await assert.rejects(a.start(input), { code: "invalid_input" }, JSON.stringify(input));
    assert.deepEqual([a.writes(), a.committed()], [[], false]);
  }
  // Owner decision 2026-12-30: a short-form run needs both, so half of the pair says which is missing.
  for (const input of [
    noPlatform,
    noDuration,
    { ...asked, targetPlatform: null },
    { ...asked, targetDurationUs: null },
    { ...asked, targetPlatform: null, targetDurationUs: null },
  ]) {
    const a = admission();
    await assert.rejects(a.start(input), { code: "target_required" }, JSON.stringify(input));
    assert.deepEqual([a.writes(), a.committed()], [[], false]);
  }
});

test("QA-414-1: a run keeps the mood of the music that the creator chose, for a complete target", async () => {
  const musical = { ...asked, targetMusicMood: "calm" },
    stored: RunTarget = { ...target, musicMood: "calm" },
    a = admission({ target: stored });
  await a.start(musical);
  assert.deepEqual(a.run()!.values.slice(-4), ["tiktok", "45000000", "calm", null]);
  const { targetPlatform: _platform, ...noPlatform } = musical,
    { targetDurationUs: _duration, ...noDuration } = musical;
  for (const [input, code] of [
    ...["Calm", "loud", "", null, 1, ["calm"], "__proto__"].map(
      (x) => [{ ...asked, targetMusicMood: x }, "invalid_input"] as const,
    ),
    [{ ...musical, revision }, "invalid_input"],
    [{ idempotencyKey: asked.idempotencyKey, targetMusicMood: "calm" }, "invalid_input"],
    [{ ...editing, targetMusicMood: "calm" }, "target_required"],
    [noPlatform, "target_required"],
    [noDuration, "target_required"],
  ] as const) {
    const b = admission();
    await assert.rejects(b.start(input), { code }, JSON.stringify(input));
    assert.deepEqual([b.writes(), b.committed()], [[], false]);
  }
  // The key stands for the music too.
  assert.equal((await admission({ existing: null, target: stored }).start(musical)).id, id(90));
  for (const [before, input] of [
    [stored, asked],
    [target, musical],
    [stored, { ...musical, targetMusicMood: "epic" }],
  ] as const)
    await assert.rejects(admission({ existing: null, target: before }).start(input), {
      code: "conflict",
    });
});

test("US-413: a run keeps the wish for B-roll, and no wish is the run from before", async () => {
  const covered = { ...asked, targetBroll: true },
    stored: RunTarget = { ...target, broll: true },
    a = admission({ target: stored });
  await a.start(covered);
  assert.deepEqual(a.run()!.values.slice(-4), ["tiktok", "45000000", null, true]);
  const plain = admission({ target });
  await plain.start({ ...asked, targetBroll: false });
  assert.deepEqual(plain.run()!.values.slice(-4), ["tiktok", "45000000", null, null]);
  const { targetPlatform: _platform, ...noPlatform } = covered;
  for (const [input, code] of [
    ...["true", 1, null, "", [true], {}].map(
      (x) => [{ ...asked, targetBroll: x }, "invalid_input"] as const,
    ),
    [{ ...covered, revision }, "invalid_input"],
    [{ ...editing, targetBroll: true }, "target_required"],
    [noPlatform, "target_required"],
  ] as const) {
    const b = admission();
    await assert.rejects(b.start(input), { code }, JSON.stringify(input));
    assert.deepEqual([b.writes(), b.committed()], [[], false]);
  }
  // The key stands for the B-roll too.
  assert.equal((await admission({ existing: null, target: stored }).start(covered)).id, id(90));
  for (const [before, input] of [
    [stored, asked],
    [target, covered],
  ] as const)
    await assert.rejects(admission({ existing: null, target: before }).start(input), {
      code: "conflict",
    });
});

test("QA-PRELLM-R3-2: an idempotency key stands for its target too", async () => {
  const same = admission({ existing: null, target });
  assert.equal((await same.start(asked)).id, id(90));
  assert.deepEqual(same.writes(), []);
  for (const [stored, input] of [
    [target, editing],
    [null, asked],
    [target, { ...asked, targetPlatform: "reels" }],
    [target, { ...asked, targetDurationUs: "46000000" }],
  ] as const)
    await assert.rejects(admission({ existing: null, target: stored }).start(input), {
      code: "conflict",
    });
});

const settings = {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    maxTokensPerRun: 300_000,
    maxCostMicrosPerRun: 500_000,
  } as const,
  configured = configuredPlanner(settings);

test("a configured planner takes revisions and runs with a target, with the limits of the operator", async () => {
  for (const [input, expected, stored] of [
    [body, revisionConfiguration(revision, configured.limits), null],
    [asked, targetedConfiguration(target, configured.limits), target],
  ] as const) {
    const a = admission({ configured, target: stored }),
      run = await a.start(input);
    const [, configuration, profile] = a.session()!.values;
    assert.deepEqual(JSON.parse(configuration as string), expected);
    assert.equal(profile, configured.profileSha256);
    assert.deepEqual(run.runtime, { driver: "controlled-loop-v1", planner: "configured" });
    assert.equal(a.committed(), true);
  }
  // Without a target there is nothing to make, so the run ends as it does without a planner. Half of
  // a target is still refused.
  const plain = admission({ configured });
  assert.deepEqual((await plain.start(editing)).runtime, {
    driver: "infrastructure-v1",
    planner: "not_configured",
  });
  assert.equal(plain.session(), undefined);
  const { targetPlatform: _platform, ...half } = asked;
  await assert.rejects(admission({ configured }).start(half), { code: "target_required" });
  // A qualification without limits opens no run by itself.
  const replayed = admission({ target });
  await replayed.start(asked);
  assert.equal(replayed.session(), undefined);
});

test("a repeated request is the same one after the operator changed the planner or its limits", async () => {
  const other = configuredPlanner({ ...settings, maxCostMicrosPerRun: 1 });
  for (const existing of [
    revisionConfiguration(revision),
    revisionConfiguration(revision, other.limits),
  ]) {
    const a = admission({ configured, existing });
    assert.equal((await a.start()).id, id(90));
    assert.deepEqual(a.writes(), []);
    await assert.rejects(
      admission({ configured, existing }).start({
        ...body,
        revision: { ...revision, request: "Remove everything" },
      }),
      { code: "conflict" },
    );
  }
});

test("a permit, a profile and limits belong together", async () => {
  const db = {} as Pool,
    other = configuredPlanner(settings);
  assert.doesNotThrow(() => new PostgresAgentRuns(db, configured.permit, other));
  for (const planner of [
    { profileSha256: "c".repeat(64), limits: configured.limits },
    { profileSha256: configured.profileSha256 },
  ])
    assert.throws(() => new PostgresAgentRuns(db, configured.permit, planner), {
      code: "forbidden",
    });
  // Nobody can write the marker of a configured planner into a qualification.
  const { runs, writes } = admission();
  await assert.rejects(
    runs.enableControlledReplay(
      owner,
      project,
      id(90),
      targetedConfiguration(target, configured.limits),
      "c".repeat(64),
    ),
    { code: "forbidden" },
  );
  // And the permit of a planner enables no replay.
  const live = admission({ configured });
  await assert.rejects(
    live.runs.enableControlledReplay(
      owner,
      project,
      id(90),
      revisionConfiguration(revision),
      configured.profileSha256,
    ),
    { code: "forbidden" },
  );
  assert.deepEqual([writes(), live.writes()], [[], []]);
});
