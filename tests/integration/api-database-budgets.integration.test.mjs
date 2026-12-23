/**
 * Issue #82: the limits PostgreSQL and the client really apply, and the order in which
 * PostgreSQL serves upload requests from two API instances.
 * The container belongs to this file. The shared development services stay up.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { after, afterEach, before, test } from "node:test";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { startPostgres } from "./support/containers.mjs";

const { AbortController } = globalThis;
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "apps/api/package.json"));
const { createServiceLogger } = require("@editagent/shared");
const { RedisJobEventPublisher } = require("@editagent/job-queue");
const {
  beginWithBudget,
  createDatabasePool,
  migrateDatabase,
} = require("./dist/infrastructure/database-pool.js");
const { DatabaseUnavailable } = require("./dist/application/database-unavailable.js");
const { UploadSessionBusy } = require("./dist/application/upload-errors.js");
const {
  PostgresUploadSessionRepository,
} = require("./dist/infrastructure/postgres-upload-sessions.js");

const UPLOAD = "018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f";
const LOCK_UPLOAD = "SELECT pg_advisory_lock(hashtextextended($1,123))";
const UNLOCK_UPLOAD = "SELECT pg_advisory_unlock(hashtextextended($1,123))";
const STATEMENT_MS = 1_000;
/** Scheduling slack on a loaded CI runner. */
const SLACK_MS = 1_500;

let postgres;
const cleanup = [];
before(async () => {
  postgres = await startPostgres();
  await migrateDatabase(config());
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
after(() => postgres?.close());

function config(urlParameters = "") {
  return {
    databaseUrl: postgres.url + urlParameters,
    databaseConnectTimeoutMs: 2_000,
    databaseStatementTimeoutMs: STATEMENT_MS,
  };
}
function openPool(urlParameters) {
  const pool = createDatabasePool(config(urlParameters));
  cleanup.push(() => pool.end());
  return pool;
}
/** Closed after the test, with any lock it holds, so that a failure cannot hang the file. */
async function checkOut(pool) {
  const client = await pool.connect();
  cleanup.push(() => client.release(true));
  return client;
}
async function show(db, name) {
  return (await db.query(`SHOW ${name}`)).rows[0][name];
}
async function elapsed(work) {
  const started = performance.now();
  await work;
  return performance.now() - started;
}
/** Waits until this many backends queue for an advisory lock. */
async function queued(db, count) {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const { rows } = await db.query(
      "SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype='advisory' AND NOT granted",
    );
    if (rows[0].waiting === count) return;
    assert.ok(performance.now() < deadline, `${rows[0].waiting} waiting, expected ${count}`);
    await delay(10);
  }
}

test("PostgreSQL and the client apply the configured limits over the connection URL", async () => {
  const options = encodeURIComponent("-c statement_timeout=0 -c work_mem=5MB");
  const pool = openPool(
    `?statement_timeout=0&query_timeout=60000&application_name=budgets&options=${options}`,
  );
  const client = await checkOut(pool);
  assert.equal(await show(client, "statement_timeout"), "1s");
  assert.equal(await show(client, "application_name"), "budgets");
  assert.equal(await show(client, "work_mem"), "5MB");
  // With the server's limit out of the way, the client's own limit has to end the wait.
  await client.query("SET statement_timeout = 0");
  const waited = await elapsed(
    assert.rejects(
      () => client.query("SELECT pg_sleep(30)"),
      (error) =>
        error instanceof DatabaseUnavailable && error.cause.message === "Query read timeout",
    ),
  );
  assert.ok(waited >= STATEMENT_MS && waited < STATEMENT_MS + 500 + SLACK_MS, `${waited}ms`);

  const publisher = new RedisJobEventPublisher(
    pool,
    "redis://127.0.0.1:1",
    createServiceLogger("api", new Writable({ write: (_chunk, _encoding, done) => done() })),
  );
  cleanup.push(() => publisher.close());
  assert.equal(await show(publisher.pool, "statement_timeout"), "250ms");
});

test("migrations wait for a lock longer than any limit in the URL or on the role", async () => {
  const admin = openPool();
  const names = ["statement_timeout", "lock_timeout"];
  for (const name of names) await admin.query(`ALTER ROLE CURRENT_USER SET ${name} = 200`);
  cleanup.push(async () => {
    for (const name of names) await admin.query(`ALTER ROLE CURRENT_USER RESET ${name}`);
  });
  const blocker = await checkOut(admin);
  await blocker.query("BEGIN");
  await blocker.query("LOCK TABLE schema_migrations IN ACCESS EXCLUSIVE MODE");
  const options = encodeURIComponent("-c lock_timeout=200");
  const migrating = migrateDatabase(
    config(`?statement_timeout=200&query_timeout=200&lock_timeout=200&options=${options}`),
  );
  const finished = migrating.then(() => performance.now());
  await delay(800);
  const unlocked = performance.now();
  await blocker.query("ROLLBACK");
  assert.ok((await finished) >= unlocked, "the migration must have waited for the lock");
});

test("a transaction budget outlasts the request limits for that transaction only", async () => {
  const pool = openPool();
  const holder = await checkOut(pool);
  const client = await checkOut(pool);
  const { pid } = (await client.query("SELECT pg_backend_pid() AS pid")).rows[0];
  // A shared fence that clears after the request limits, within the declared budget.
  await holder.query("SELECT pg_advisory_lock_shared(82)");
  const budget = { statementTimeoutMs: 6_000, lockTimeoutMs: 5_000 };
  await beginWithBudget(client, budget);
  assert.equal(await show(client, "statement_timeout"), "6s");
  assert.equal(await show(client, "lock_timeout"), "5s");
  const fenced = client.query("SELECT pg_advisory_xact_lock(82)");
  await delay(STATEMENT_MS + 500 + 700);
  await holder.query("SELECT pg_advisory_unlock_shared(82)");
  await fenced;
  await client.query("COMMIT");

  assert.equal(await show(client, "statement_timeout"), "1s");
  assert.equal(await show(client, "lock_timeout"), "0");
  await assert.rejects(
    () => client.query("SELECT pg_sleep(30)"),
    (error) => error instanceof DatabaseUnavailable && error.cause.code === "57014",
  );

  // An expired lock wait says so, and leaves the connection usable.
  await holder.query("SELECT pg_advisory_lock_shared(82)");
  await beginWithBudget(client, { statementTimeoutMs: 2_000, lockTimeoutMs: 300 });
  await assert.rejects(() => client.query("SELECT pg_advisory_xact_lock(82)"), { code: "55P03" });
  await client.query("ROLLBACK");
  await holder.query("SELECT pg_advisory_unlock_shared(82)");
  assert.equal((await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid, pid);
});

test("upload requests on two API instances are served in arrival order", async () => {
  const observer = openPool();
  const [one, two] = [openPool(), openPool()].map(
    (pool) => new PostgresUploadSessionRepository(pool),
  );
  const holder = await checkOut(observer);
  await holder.query(LOCK_UPLOAD, [UPLOAD]);
  const order = [];
  const older = one.withSession(UPLOAD, async () => order.push("older"));
  await queued(observer, 1);
  // Longer than one request statement may run, so the older wait must have survived it.
  await delay(STATEMENT_MS + 500 + 300);
  const newer = two.withSession(UPLOAD, async () => order.push("newer"));
  await queued(observer, 2);
  const newest = one.withSession(UPLOAD, async () => order.push("newest"));
  await queued(observer, 3);
  await holder.query(UNLOCK_UPLOAD, [UPLOAD]);
  // Arrives last, just as the lock becomes free.
  const latest = two.withSession(UPLOAD, async () => order.push("latest"));
  await Promise.all([older, newer, newest, latest]);
  assert.deepEqual(order, ["older", "newer", "newest", "latest"]);
});

test("an upload waiter gives up at its deadline without disturbing a long completion", async () => {
  const observer = openPool();
  const holding = new PostgresUploadSessionRepository(openPool(), 500);
  const waiting = new PostgresUploadSessionRepository(openPool(), 500);
  let completed = false;
  let started;
  const running = new Promise((resolve) => {
    started = resolve;
  });
  const completion = holding.withSession(UPLOAD, async () => {
    started();
    await delay(STATEMENT_MS + 1_500);
    completed = true;
  });
  await running;
  const waited = await elapsed(
    assert.rejects(
      waiting.withSession(UPLOAD, async () => assert.fail("must not run")),
      UploadSessionBusy,
    ),
  );
  assert.ok(waited >= 450 && waited < 500 + SLACK_MS, `${waited}ms`);
  assert.equal(completed, false);

  // A caller that leaves frees its place at once.
  const caller = new AbortController();
  const left = new PostgresUploadSessionRepository(openPool()).withSession(
    UPLOAD,
    async () => assert.fail("must not run"),
    caller.signal,
  );
  await queued(observer, 1);
  caller.abort();
  assert.ok((await elapsed(assert.rejects(left, UploadSessionBusy))) < 500);

  const next = new PostgresUploadSessionRepository(openPool()).withSession(
    UPLOAD,
    async () => completed,
  );
  await completion;
  assert.equal(await next, true, "the next request runs after the completion");
  await queued(observer, 0);
  const { rows } = await observer.query(
    "SELECT count(*)::int AS held FROM pg_locks WHERE locktype='advisory'",
  );
  assert.equal(rows[0].held, 0);
});
