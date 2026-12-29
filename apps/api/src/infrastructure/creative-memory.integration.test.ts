/** US-409 against PostgreSQL: the store, the audited tool, the context of a run and the settings. */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  PostgresAgentContextSource,
  buildAgentContext,
  packagedPrompts,
} from "@editagent/agent-core";
import {
  type CreativeMemoryChange,
  frameRate,
  instant,
  Project,
  projectId,
  Timeline,
  timelineId,
  userId,
} from "@editagent/domain";
import {
  contentHash,
  MEMORY_TOOL,
  PostgresCreativeMemoryStore,
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  registerMemoryTool,
  ToolExecutor,
  ToolRegistry,
} from "@editagent/tool-sdk";
import { Pool } from "pg";
import { ProjectNotFoundError } from "../application/project-access.js";
import { applyMigrations } from "./migrate.js";
import { PostgresCreativeMemories } from "./postgres-creative-memories.js";
import { PostgresProjectRepository } from "./postgres-project-repository.js";

const TEST_DATABASE = "editagent_us409";
const OWNER = userId("018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f");
const VIEWER = userId("018f6b6e-7c3a-7222-8d3e-9c0b1a2d3e4f");
const PROJECT = projectId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f");
const OTHER = projectId("018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f");
const TIMELINE = timelineId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f");
const OTHER_TIMELINE = timelineId("018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f");
const OTHER_FONT = "018f6b6e-7c3a-7b2e-8d3e-9c0b1a2d3e4f";
const RUN = "018f6b6e-7c3a-7b2f-8d3e-9c0b1a2d3e4f";
const adminUrl =
  process.env["DATABASE_URL"] ??
  "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";
const url = new URL(adminUrl);

const emptyTimeline = (id: string, project: string) =>
  new Timeline(id, project, "0", {
    composition: { width: 1080, height: 1920, frameRate: frameRate(25n, 1n), durationUs: 0n },
    sources: [],
    tracks: [],
  }).toSnapshot();

describe("creative memory against PostgreSQL", { concurrency: 1 }, () => {
  let pool: Pool;
  const store = () => new PostgresCreativeMemoryStore(pool);
  const executor = () => {
    const authority = new PostgresToolAuthority(pool, async (project, id) => {
      const { rows } = await pool.query<{ snapshot: unknown }>(
        "SELECT snapshot FROM editing_timelines WHERE id=$1 AND project_id=$2",
        [id, project],
      );
      if (!rows[0]) throw new Error("No such timeline.");
      return Timeline.restore(rows[0].snapshot);
    });
    return new ToolExecutor(
      registerMemoryTool(new ToolRegistry(), store()),
      authority,
      new PostgresToolAuditRepository(pool, 1_000),
    );
  };
  const remember = (input: Record<string, unknown>, change: Record<string, unknown> = {}) =>
    executor().execute({
      ...MEMORY_TOOL,
      callerId: OWNER,
      projectId: PROJECT,
      resource: { kind: "timeline", id: TIMELINE },
      input: { basis: "agent_decision", fonts: [], ...input },
      ...change,
    });
  const settings = (change: CreativeMemoryChange, project = PROJECT) =>
    new PostgresCreativeMemories(pool).save(OWNER, project, null, change);
  const count = async () =>
    (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM project_creative_memory"))
      .rows[0]!.n;

  before(async () => {
    const admin = new Pool({ connectionString: adminUrl });
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
    await admin.end();
    url.pathname = `/${TEST_DATABASE}`;
    pool = new Pool({ connectionString: url.toString() });
    await applyMigrations(pool);
    for (const [id, name] of [
      [OWNER, "owner"],
      [VIEWER, "viewer"],
    ])
      await pool.query(
        `INSERT INTO users (id, email, password_hash, failed_login_count, created_at, updated_at)
         VALUES ($1, $2, $3, 0, 10, 10)`,
        [id, `${name}@example.test`, "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA"],
      );
    const projects = new PostgresProjectRepository(pool);
    for (const id of [PROJECT, OTHER])
      await projects.save(
        Project.create(id, "Launch", OWNER, instant(10n)).grantMembership(
          OWNER,
          VIEWER,
          "viewer",
          instant(10n),
        ),
        null,
      );
    for (const [id, project] of [
      [TIMELINE, PROJECT],
      [OTHER_TIMELINE, OTHER],
    ] as const) {
      const snapshot = emptyTimeline(id, project);
      await pool.query(
        "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3,$4)",
        [id, project, JSON.stringify(snapshot), contentHash(snapshot)],
      );
    }
    await pool.query(
      `INSERT INTO fonts (id, project_id, display_filename, source_format, source_sha256, format,
         content_sha256, byte_size, storage_key, family, weights, styles, scripts, variable, tags,
         validator, created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, 'A.ttf', 'ttf', $3::text, 'ttf', $3::text, 10,
         'projects/' || $2::text || '/fonts/sha256/' || $3::text || '.ttf', 'A', '{400}',
         '{normal}', '{Latn}', false, '{}', 'test', 10, 10)`,
      [OTHER_FONT, OTHER, "ab".repeat(32)],
    );
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM project_creative_memory");
  });
  after(async () => {
    await pool.end();
  });

  test("AC2: a decision is stored with its timeline state and execution, and survives a restart", async () => {
    const { output, record } = await remember({ zoomIntensity: 1.2 });
    assert.deepEqual(output, {
      schemaVersion: 1,
      kind: "creative-memory",
      revision: 1,
      changed: true,
    });
    const { rows } = await pool.query(
      `SELECT revision,timeline_id::text,timeline_sha256,origin,actor_id::text,execution_id::text
       FROM project_creative_memory`,
    );
    const state = contentHash(emptyTimeline(TIMELINE, PROJECT));
    assert.deepEqual(rows, [
      {
        revision: 1,
        timeline_id: TIMELINE,
        timeline_sha256: state,
        origin: "agent_decision",
        actor_id: OWNER,
        execution_id: record.id,
      },
    ]);
    const audited = await pool.query("SELECT outcome,tool_name FROM tool_executions WHERE id=$1", [
      record.id,
    ]);
    assert.deepEqual(audited.rows, [{ outcome: "succeeded", tool_name: MEMORY_TOOL.name }]);
    // A new pool is a new process.
    await pool.end();
    pool = new Pool({ connectionString: url.toString() });
    assert.deepEqual(await store().read(PROJECT), {
      revision: 1,
      timelineSha256: state,
      memory: { schemaVersion: "1.0.0", zoomIntensity: 1.2 },
    });
    assert.equal(await store().read(OTHER), null);
  });

  test("AC2: the context of a new run holds the memory of its project only", async () => {
    await settings({ zoomIntensity: 3 }, OTHER);
    await remember({ zoomIntensity: 1.2 });
    const snapshot = emptyTimeline(TIMELINE, PROJECT),
      source = contentHash(snapshot);
    // The columns that the source reads. How a run is admitted is not the question here.
    const rows: Record<string, unknown[]> = {
      agent_runs: [
        { source_timeline_id: TIMELINE, source_sha256: source, source_snapshot: snapshot },
      ],
    };
    const runs = {
      connect: async () => {
        const db = await pool.connect();
        return {
          query: (sql: string, values?: unknown[]) =>
            sql.includes("FROM agent_runs")
              ? Promise.resolve({ rows: rows.agent_runs, rowCount: 1 })
              : db.query(sql, values),
          release: () => db.release(),
        };
      },
    } as unknown as Pool;
    const built = await buildAgentContext(
      new PostgresAgentContextSource(runs, new ToolRegistry(), {
        pins: [],
        creativity: ["balanced"],
      }),
      packagedPrompts(),
      {
        actorId: OWNER,
        projectId: PROJECT,
        runId: RUN,
        expectedSourceSha256: source,
        prompt: { id: "agent-context", version: "1.0.0" },
        creator: { request: "Make a reel", preferences: "", creativity: "balanced" },
        budget: { contextWindow: 65536, responseMargin: 4096, toolMargin: 4096 },
      },
    );
    assert.ok(built.ok, JSON.stringify(built));
    assert.deepEqual(JSON.parse(built.serialized).untrustedData.creativeMemory, {
      revision: 1,
      timelineSha256: source,
      schemaVersion: "1.0.0",
      zoomIntensity: 1.2,
    });
  });

  test("AC3: another project, a viewer and a foreign font or timeline are refused", async () => {
    const write = { projectId: PROJECT, actorId: OWNER, timelineId: TIMELINE, executionId: null };
    const change = { zoomIntensity: 1.2 };
    for (const refused of [
      { ...write, actorId: VIEWER },
      { ...write, actorId: OTHER_FONT },
      { ...write, timelineId: OTHER_TIMELINE },
      { ...write, projectId: RUN },
    ])
      await assert.rejects(store().record({ ...refused, origin: "user_settings", change }), {
        code: "denied",
      });
    await assert.rejects(
      store().record({
        ...write,
        origin: "user_settings",
        change: { fonts: { titles: OTHER_FONT } },
      }),
      /not in the font list/,
    );
    for (const call of [
      { projectId: OTHER },
      { callerId: VIEWER },
      { resource: { kind: "project", id: PROJECT } },
    ])
      await assert.rejects(remember({ zoomIntensity: 1.2 }, call));
    await assert.rejects(remember({ fonts: [{ role: "titles", fontId: OTHER_FONT }] }), {
      code: "denied",
    });
    await assert.rejects(
      new PostgresCreativeMemories(pool).save(OWNER, PROJECT, OTHER_TIMELINE, change),
      ProjectNotFoundError,
    );
    assert.equal(await count(), 0);
    // A role that somebody lost, and a project that somebody deleted, count at once.
    await pool.query("UPDATE projects SET deleted_at=20, updated_at=20 WHERE id=$1", [OTHER]);
    await assert.rejects(settings(change, OTHER), ProjectNotFoundError);
    await pool.query("UPDATE projects SET deleted_at=NULL WHERE id=$1", [OTHER]);
  });

  test("AC4: the agent cannot replace a value, a person and a request of the user can", async () => {
    await settings({ zoomIntensity: 1.2, userPreferences: "Calm." });
    await assert.rejects(remember({ zoomIntensity: 2 }), { code: "memory_conflict" });
    await remember({ zoomIntensity: 1.2 });
    assert.equal(await count(), 1);
    await remember({ basis: "user_request", zoomIntensity: 1.5 });
    assert.deepEqual((await store().read(PROJECT))?.memory, {
      schemaVersion: "1.0.0",
      zoomIntensity: 1.5,
      userPreferences: "Calm.",
    });
    const forgotten = await settings({ zoomIntensity: null });
    assert.deepEqual(
      [forgotten.revision, forgotten.memory],
      [3, { schemaVersion: "1.0.0", userPreferences: "Calm." }],
    );
  });

  test("writers of one project take turns, so no change is lost", async () => {
    const fonts = ["captions", "titles", "keywords", "metadata"] as const;
    await Promise.all(fonts.map((role) => settings({ fonts: { [role]: "cairo" } })));
    const stored = await store().read(PROJECT);
    assert.equal(stored?.revision, 4);
    assert.deepEqual(Object.keys(stored?.memory.fonts ?? {}).sort(), [...fonts].sort());
  });

  test("a write that is cancelled before its commit leaves nothing", async () => {
    const stop = new AbortController();
    stop.abort();
    await assert.rejects(
      store().record(
        {
          projectId: PROJECT,
          actorId: OWNER,
          timelineId: null,
          executionId: null,
          origin: "user_settings",
          change: { zoomIntensity: 1.2 },
        },
        stop.signal,
      ),
    );
    assert.equal(await count(), 0);
  });

  test("AC5: the table and the reader refuse a row that the application would not write", async () => {
    const insert = (memory: unknown, change: Record<string, unknown> = {}) => {
      const row = {
        project_id: PROJECT,
        revision: 1,
        memory: JSON.stringify(memory),
        timeline_id: null,
        timeline_sha256: null,
        origin: "user_settings",
        actor_id: OWNER,
        execution_id: null,
        ...change,
      };
      const names = Object.keys(row);
      return pool.query(
        `INSERT INTO project_creative_memory (${names.join()})
         VALUES (${names.map((_, n) => `$${n + 1}`).join()})`,
        Object.values(row),
      );
    };
    const valid = { schemaVersion: "1.0.0" };
    for (const [memory, change] of [
      [[], {}],
      [{}, {}],
      [{ schemaVersion: "2.0.0" }, {}],
      [{ ...valid, userPreferences: "x".repeat(9000) }, {}],
      [valid, { revision: 0 }],
      [valid, { origin: "model" }],
      [valid, { origin: "agent_decision" }],
      [valid, { timeline_id: TIMELINE }],
      [valid, { timeline_sha256: "a".repeat(64) }],
    ] as const)
      await assert.rejects(insert(memory, change), { code: "23514" }, JSON.stringify(change));
    await insert({ ...valid, permissions: ["render"] });
    await assert.rejects(store().read(PROJECT));
  });
});
