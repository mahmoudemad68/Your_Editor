/**
 * QA-414-3: Compose starts the workers beside the API, and only the API applies migrations. The render
 * and the agent worker read `project_asset_credits` (0044) for every timeline. Both start here as real
 * processes on a database that stops before it, with work in their queues. They must take none of it
 * before the API has migrated.
 *
 * Needs a build. DATABASE_URL and REDIS_URL name running servers; without them it starts containers.
 */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Pool } from "pg";

import { applyMigrations } from "../../apps/api/dist/infrastructure/migrate.js";
import { createControlledReplayPermit } from "../../packages/agent-core/dist/index.js";
import { createUuidV7 } from "../../packages/domain/dist/index.js";
import {
  BullMqJobQueue,
  PostgresJobRepository,
  enqueueJob,
  missingColumns,
} from "../../packages/job-queue/dist/index.js";
import { consumeControlledWorker } from "../../workers/agent-worker/dist/controlled.js";
import { startPostgres, startRedis } from "./support/containers.mjs";

const { AbortController } = globalThis;
const root = fileURLToPath(new URL("../..", import.meta.url));
const migrations = path.join(root, "apps/api/migrations");
const newId = () => createUuidV7(Date.now(), randomBytes(10));
const cleanup = [];
let admin, adminUrl, redisUrl;

before(
  async () => {
    adminUrl = process.env.DATABASE_URL;
    redisUrl = process.env.REDIS_URL;
    if (!adminUrl) {
      const postgres = await startPostgres();
      cleanup.push(() => postgres.close());
      adminUrl = postgres.url;
    }
    if (!redisUrl) {
      const redis = await startRedis();
      cleanup.push(() => redis.close());
      redisUrl = redis.url;
    }
    admin = new Pool({ connectionString: adminUrl });
    cleanup.push(() => admin.end());
  },
  { timeout: 600_000 },
);
after(async () => {
  for (const close of cleanup.reverse()) await close();
});

async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(50);
  }
  assert.fail(`${what} did not happen in ${ms} ms`);
}
/** An HTTP server for the length of one test. */
async function serve(t, listener, ...where) {
  const server = http.createServer(listener).listen(...where);
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve).closeAllConnections()));
  return server;
}
async function freePort() {
  const server = http.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A database that an API of the release before 0044 left behind, with one project in it. */
async function outdatedDatabase(t) {
  const name = `schema_wait_${randomUUID().replaceAll("-", "")}`,
    url = new URL(adminUrl);
  url.pathname = `/${name}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const pool = new Pool({ connectionString: url.href });
  // The forced drop can end a connection that is still closing.
  pool.on("error", () => undefined);
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  });
  await pool.query(
    "CREATE TABLE schema_migrations (id text PRIMARY KEY, applied_at timestamptz DEFAULT now())",
  );
  for (const file of (await readdir(migrations)).filter((f) => f.endsWith(".sql")).sort()) {
    if (file >= "0044") break;
    await pool.query(await readFile(path.join(migrations, file), "utf8"));
    await pool.query("INSERT INTO schema_migrations(id) VALUES ($1)", [file]);
  }
  assert.deepEqual(
    await missingColumns(pool, ["project_asset_credits.asset_id", "agent_runs.id"]),
    ["project_asset_credits.asset_id"],
  );
  const [owner, project] = [newId(), newId()];
  await pool.query(
    "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES ($1,$2,'$argon2id$test',0,0)",
    [owner, `${owner}@example.com`],
  );
  await pool.query("INSERT INTO projects(id,name,created_at,updated_at) VALUES ($1,'t',0,0)", [
    project,
  ]);
  await pool.query("INSERT INTO project_memberships VALUES ($1,$2,'owner',0)", [project, owner]);
  return { pool, url: url.href, owner, project };
}
/** The shipped entry point of a worker, with its log. */
async function start(t, worker, env) {
  const port = await freePort(),
    child = fork(path.join(root, `workers/${worker}/dist/index.js`), [], {
      execArgv: [
        "--import",
        pathToFileURL(path.join(root, "tests/integration/support/worker-process-hooks.mjs")).href,
      ],
      env: { PATH: process.env.PATH, REDIS_URL: redisUrl, TEST_HEALTH_PORT: String(port), ...env },
      stdio: ["ignore", "pipe", "inherit", "ipc"],
    });
  t.after(() => child.kill("SIGKILL"));
  let log = "";
  child.stdout.setEncoding("utf8").on("data", (text) => (log += text));
  const status = (route) =>
    fetch(`http://127.0.0.1:${port}${route}`).then(
      (response) => response.status,
      () => 0,
    );
  return {
    child,
    status,
    logged: (message) =>
      log
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((line) => line.message === message),
  };
}
/** The same steps for both workers: they wait with a log line and no job, then the API migrates. */
async function waitsForTheMigration(t, { database, worker, untouched, taken }) {
  await until(() => worker.logged("schema.waiting").length === 1, "the log line");
  const [line] = worker.logged("schema.waiting");
  assert.equal(line.errorCode, "schema_outdated");
  assert.match(line.component, /project_asset_credits\.asset_id/);
  // Without the wait the job is taken within a tenth of a second.
  await sleep(3_000);
  await untouched();
  assert.equal(await worker.status("/health"), 200);
  assert.equal(await worker.status("/ready"), 503);
  assert.equal(worker.logged("schema.waiting").length, 1);

  assert.equal((await applyMigrations(database.pool))[0], "0044_project_asset_credits.sql");
  await until(taken, "the job");
  await until(async () => (await worker.status("/ready")) === 200, "readiness");
  worker.child.kill("SIGTERM");
  const [code] = await once(worker.child, "exit");
  assert.equal(code, 0);
}

test(
  "the render worker takes no job before the database has the credits",
  { timeout: 90_000 },
  async (t) => {
    const database = await outdatedDatabase(t),
      directory = await mkdtemp(path.join(tmpdir(), "schema-wait-")),
      socket = path.join(directory, "control.sock"),
      queueName = `render-schema-${randomBytes(4).toString("hex")}`;
    t.after(() => rm(directory, { recursive: true, force: true }));
    // An idle executor and a bucket: everything else that the worker needs is there.
    await serve(t, (_request, response) => response.end("idle"), socket);
    const storage = await serve(t, (_request, response) => response.end(), 0, "127.0.0.1");
    const queue = new BullMqJobQueue(redisUrl),
      jobs = new PostgresJobRepository(database.pool),
      id = newId();
    t.after(() => queue.close(true));
    await enqueueJob(
      { jobs, queue, now: () => BigInt(Date.now()), newAttemptId: newId },
      {
        id,
        queueName,
        jobType: "render.remotion",
        idempotencyKey: `render:${id}`,
        payload: { schemaVersion: 1 },
        subject: { kind: "project", projectId: database.project },
        timeoutMs: 5_000,
        maxAttempts: 1,
        backoffBaseMs: 10,
      },
    );
    const status = async () =>
      (await database.pool.query("SELECT status FROM jobs WHERE id=$1", [id])).rows[0].status;
    const worker = await start(t, "render-worker", {
      DATABASE_URL: database.url,
      EDITAGENT_RENDER_QUEUE: queueName,
      S3_ENDPOINT: `http://127.0.0.1:${storage.address().port}`,
      S3_BUCKET: "editagent",
      S3_REGION: "us-east-1",
      S3_ACCESS_KEY_ID: "test-access",
      S3_SECRET_ACCESS_KEY: "test-secret-key",
      TEST_EXECUTOR_SOCKET: socket,
    });
    await waitsForTheMigration(t, {
      database,
      worker,
      untouched: async () => assert.equal(await status(), "Queued"),
      // This job has no timeline, so an attempt at it fails. That it was taken is what counts.
      taken: async () => (await status()) === "Failed",
    });
  },
);

/** A run as the API of the release before 0044 admits it. */
async function admitRun({ pool, owner, project }) {
  const id = newId(),
    hash = "a".repeat(64);
  await pool.query(
    `INSERT INTO agent_runs(id,project_id,actor_id,admission_key,correlation_id,
       request_correlation_sha256,created_at_ms,updated_at_ms,deadline_at_ms)
     VALUES ($1,$2,$3,$4,$5,$4,$6,$6,$7)`,
    [id, project, owner, hash, newId(), Date.now(), Date.now() + 120_000],
  );
  return id;
}
const runState = async ({ pool }, id) =>
  (
    await pool.query(
      "SELECT r.state,r.generation,j.id AS job FROM agent_runs r LEFT JOIN jobs j ON j.id=r.id WHERE r.id=$1",
      [id],
    )
  ).rows[0];
const waiting = { state: "Pending", generation: 0, job: null };

for (const planner of [false, true])
  test(
    `the agent worker ${planner ? "with" : "without"} a planner takes no run before the database has the credits`,
    { timeout: 90_000 },
    async (t) => {
      const database = await outdatedDatabase(t),
        id = await admitRun(database),
        directory = await mkdtemp(path.join(tmpdir(), "schema-wait-")),
        key = path.join(directory, "key");
      t.after(() => rm(directory, { recursive: true, force: true }));
      await writeFile(key, `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 });
      const worker = await start(t, "agent-worker", {
        DATABASE_URL: database.url,
        ...(planner
          ? {
              EDITAGENT_PLANNER_PROVIDER: "anthropic",
              EDITAGENT_ANTHROPIC_API_KEY_FILE: key,
              EDITAGENT_RENDER_VERSION: "d".repeat(64),
            }
          : {}),
      });
      await waitsForTheMigration(t, {
        database,
        worker,
        untouched: async () => assert.deepEqual(await runState(database, id), waiting),
        // The run asks for nothing that a planner could do, so both workers end it without a request.
        taken: async () => (await runState(database, id)).state === "Failed",
      });
      assert.equal(
        worker.logged("service.started")[0].component,
        planner ? "anthropic:claude-sonnet-5-5" : "planner:not_configured",
      );
    },
  );

test(
  "the controlled agent worker waits too, and a shutdown ends its wait",
  { timeout: 60_000 },
  async (t) => {
    const database = await outdatedDatabase(t),
      id = await admitRun(database),
      stop = new AbortController(),
      permit = createControlledReplayPermit({
        nodeEnvironment: "test",
        runtime: "development",
        qualification: "isolated-v1",
      });
    const untouchable = new Proxy({}, { get: () => assert.fail("The worker used its queue") });
    let errors = 0;
    const consuming = consumeControlledWorker(
      {
        pool: database.pool,
        queue: untouchable,
        permit,
        render: {},
        modelForRun: () => assert.fail(),
      },
      stop.signal,
      () => errors++,
    );
    await sleep(2_500);
    assert.deepEqual(await runState(database, id), waiting);
    stop.abort();
    await consuming;
    assert.equal(errors, 0);
  },
);
