/** What the agent-run integration tests share: a database of their own on the real PostgreSQL, the real
 * queue and the API. Stripped from production images. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type ChildProcess } from "node:child_process";
import { Pool } from "pg";
import { PostgresAgentRuns, newAgentId } from "@editagent/agent-core";
import { Timeline, userId, type TimelineSnapshot } from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import { BullMqJobQueue } from "@editagent/job-queue";
import { applyMigrations } from "../infrastructure/migrate.js";
import { createApiApplication } from "../create-api-application.js";
import { PostgresProjectRepository } from "../infrastructure/postgres-project-repository.js";
import { InMemoryMediaAssetRepository } from "../application/in-memory-media-repository.js";
import { MemoryObjectStorage } from "../application/memory-object-storage.js";
import { NodeProjectIdGenerator } from "../infrastructure/node-project-id-generator.js";
import { NodeMediaAssetIdGenerator } from "../infrastructure/node-media-asset-id-generator.js";
import { JwtSessionTokens } from "../infrastructure/jwt-session-tokens.js";
import { PostgresRefreshSessionRepository } from "../infrastructure/postgres-identity-repository.js";
import { issueSessionAccess } from "./access-session.js";
import { authenticateRequest } from "../presentation/authenticate-request.js";
import { requireCookieCsrf } from "../presentation/csrf.js";

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(check: () => Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(25);
  }
  assert.fail("bounded condition did not arrive");
}
/**
 * Waits until a process that this test started answers its readiness probe, and fails at once if the
 * process ends. Loading the modules is work for the CPU: the API takes 2 seconds on an idle machine
 * and was measured at 12.7 seconds on two shared cores. The bound is only for a process that hangs.
 */
export async function started(proc: ChildProcess, readyUrl: string): Promise<void> {
  await until(async () => {
    assert.ok(proc.exitCode === null && proc.signalCode === null, "the process ended before ready");
    try {
      const response = await fetch(readyUrl, { signal: AbortSignal.timeout(1000) });
      await response.arrayBuffer();
      return response.ok;
    } catch {
      return false;
    }
  }, 30_000);
}
/**
 * Resolves once PostgreSQL has ended every connection to `database`. `pool.end()` resolves
 * before that, and a forced drop could then kill a closing connection. This test's pool has
 * no error listener, so that is an uncaught error. After the bound it returns anyway: the
 * forced drop reports the connection that was never closed.
 */
async function disconnected(admin: Pool, database: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  const open = () =>
    admin.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' LIMIT 1",
      [database],
    );
  while ((await open()).rowCount !== 0 && Date.now() < end) await sleep(10);
}
async function openWorld(redisDatabase: number) {
  const adminUrl =
    process.env.DATABASE_URL ??
    "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";
  const name = `editagent_agent76_${process.pid}`,
    url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const admin = new Pool({ connectionString: adminUrl }),
    // As in agent-worker, for four runs and the cleanup of abandoned renders.
    pool = new Pool({ connectionString: url.href, max: 11 });
  const redis = new URL(process.env.REDIS_URL ?? "redis://127.0.0.1:6379/0");
  redis.pathname = `/${redisDatabase}`;
  const queue = new BullMqJobQueue(redis.href, { lockDurationMs: 2000 }),
    runs = new PostgresAgentRuns(pool);
  const owner = userId(newAgentId()),
    editor = userId(newAgentId()),
    viewer = userId(newAgentId()),
    foreign = userId(newAgentId());
  // A test can move the clock of the API.
  const clock = { now: BigInt(Date.now()) };
  const tokens = new JwtSessionTokens("agent-integration-document-signing-key-32chars");
  const sessions = new PostgresRefreshSessionRepository(pool);
  const app = await createApiApplication(
    {
      agentRuns: runs,
      projects: new PostgresProjectRepository(pool),
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      clock: { now: () => clock.now },
      ids: new NodeProjectIdGenerator(),
      mediaIds: new NodeMediaAssetIdGenerator(),
      presignTtlSeconds: 60,
    },
    (use) => {
      use(authenticateRequest(tokens, sessions, () => clock.now));
      const csrf = requireCookieCsrf();
      use((req, res, next) => csrf(req, res as Parameters<typeof csrf>[1], next));
    },
  );
  const children = new Set<ChildProcess>();
  let created = false;
  const fixture = async (durationUs = "2000000") => {
    const project = newAgentId(),
      id = newAgentId(),
      track = newAgentId(),
      clip = newAgentId(),
      source = newAgentId();
    await pool.query(
      "INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,'Agent fixture',1,1)",
      [project],
    );
    for (const [actor, role] of [
      [owner, "owner"],
      [editor, "editor"],
      [viewer, "viewer"],
    ])
      await pool.query(
        "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,$3,1)",
        [project, actor, role],
      );
    const snapshot: TimelineSnapshot = {
      id,
      projectId: project,
      createdAt: "1",
      composition: {
        width: 320,
        height: 180,
        frameRate: { numerator: "25", denominator: "1" },
        durationUs,
      },
      sources: [{ id: source, kind: "video", durationUs }],
      tracks: [
        {
          id: track,
          timelineId: id,
          kind: "video",
          transitions: [],
          clips: [
            {
              id: clip,
              trackId: track,
              kind: "video",
              inPoint: "0",
              outPoint: durationUs,
              timelineStartUs: "0",
              sourceId: source,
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
    Timeline.restore(snapshot);
    await pool.query(
      "INSERT INTO media_assets(id,project_id,kind,storage_key,upload_state,display_filename,mime_type,byte_size,content_sha256,created_at,updated_at) VALUES($1,$2,'video',$4,'uploaded','fixture.mp4','video/mp4',100,$3,1,1)",
      [source, project, "a".repeat(64), `projects/${project}/media/sha256/${"a".repeat(64)}`],
    );
    const hash = contentHash(snapshot);
    await pool.query(
      "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3::jsonb,$4)",
      [id, project, JSON.stringify(snapshot), hash],
    );
    return {
      project,
      id,
      clip,
      snapshot,
      hash,
      start: (more: object = {}) =>
        runs.start(
          owner,
          project,
          { idempotencyKey: newAgentId(), timelineId: id, stateSha256: hash, ...more },
          newAgentId(),
        ),
    };
  };
  /** Creates the database and starts the API. */
  const start = async () => {
    await admin.query(`CREATE DATABASE ${name}`);
    created = true;
    await applyMigrations(pool);
    assert.ok(
      (await pool.query("SELECT id FROM schema_migrations WHERE id='0022_agent_runs.sql'"))
        .rowCount === 1,
    );
    for (const actor of [owner, editor, viewer, foreign])
      await pool.query(
        "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$test-fixture',1,1)",
        [actor, `${actor}@example.test`],
      );
    await app.listen(0, "127.0.0.1");
    const root = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/projects`;
    const headers = async (actor = owner) => ({
      "content-type": "application/json",
      cookie: `editagent_access=${(await issueSessionAccess(tokens, sessions, actor, clock.now)).token}; editagent_csrf=agent-fixture-csrf`,
      "x-editagent-csrf": "agent-fixture-csrf",
    });
    const post = async (route: string, body: unknown = {}, actor = owner) =>
      fetch(root + route, {
        method: "POST",
        headers: await headers(actor),
        body: JSON.stringify(body),
      });
    return { root, headers, post };
  };
  const close = async () => {
    for (const proc of children)
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    await app.close();
    await queue.close(true);
    await pool.end();
    if (created) {
      await disconnected(admin, name);
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    }
    await admin.end();
  };
  const world = {
    name,
    url,
    redis,
    pool,
    queue,
    runs,
    owner,
    editor,
    viewer,
    foreign,
    clock,
    tokens,
    sessions,
    children,
    fixture,
  };
  return { world, start, close };
}
type Opened = Awaited<ReturnType<typeof openWorld>>;
export type AgentRunsWorld = Opened["world"] & Awaited<ReturnType<Opened["start"]>>;
export type AgentFixture = Awaited<ReturnType<AgentRunsWorld["fixture"]>>;
/** One test with a world of its own. Each file has another Redis database, so that no worker takes the
 * jobs of another file. */
export function agentRunsTest(
  title: string,
  redisDatabase: number,
  body: (t: TestContext, world: AgentRunsWorld) => Promise<void>,
): void {
  test(title, { timeout: 180_000 }, async (t) => {
    const { world, start, close } = await openWorld(redisDatabase);
    try {
      await body(t, { ...world, ...(await start()) });
    } finally {
      await close();
    }
  });
}
