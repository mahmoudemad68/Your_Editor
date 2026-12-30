/**
 * The API's database pool against a PostgreSQL server that stops answering.
 * A small wire-protocol server stands in for PostgreSQL, so an outage can start
 * at an exact statement and no Docker is needed. api-database-outage repeats the
 * main cases against the real server.
 */
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const { AbortController, AbortSignal } = globalThis;
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "apps/api/package.json"));
const { createServiceLogger } = require("@editagent/shared");
const { Project, instant, mediaAssetId, projectId, userId } = require("@editagent/domain");
const {
  beginWithBudget,
  changeBudget,
  createDatabasePool,
  createTelemetryPool,
  migrateDatabase,
} = require("./dist/infrastructure/database-pool.js");
const { PostgresRenderTraces } = require("./dist/infrastructure/postgres-render-traces.js");
const { UploadSessionBusy } = require("./dist/application/upload-errors.js");
const { RedisJobEventPublisher } = require("@editagent/job-queue");
const { DatabaseUnavailable } = require("./dist/application/database-unavailable.js");
const { createApiApplication } = require("./dist/create-api-application.js");
const { bindActor } = require("./dist/presentation/actor.js");
const { authenticateRequest } = require("./dist/presentation/authenticate-request.js");
const { JwtSessionTokens } = require("./dist/infrastructure/jwt-session-tokens.js");
const {
  PostgresRefreshSessionRepository,
} = require("./dist/infrastructure/postgres-identity-repository.js");
const {
  InMemoryMediaAssetRepository,
} = require("./dist/application/in-memory-media-repository.js");
const { InMemoryProjectRepository } = require("./dist/application/in-memory-project-repository.js");
const { MemoryObjectStorage } = require("./dist/application/memory-object-storage.js");
const { GetMediaAnalysis } = require("./dist/application/media-analysis.js");
const {
  PostgresProjectRepository,
} = require("./dist/infrastructure/postgres-project-repository.js");
const {
  PostgresUploadSessionRepository,
} = require("./dist/infrastructure/postgres-upload-sessions.js");
const { PostgresCaptionEdits } = require("./dist/infrastructure/postgres-caption-edits.js");

const ACTOR = userId("018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f");
const PROJECT = projectId("018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f");
const MEDIA = mediaAssetId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f");
const UPLOAD = "018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f";
const CONNECT_MS = 1_000;
const STATEMENT_MS = 1_500;
/** The pool gives up on the client 500 ms after PostgreSQL should have cancelled. */
const QUERY_MS = STATEMENT_MS + 500;
/** Scheduling slack on a loaded CI runner. Too short to hide a second wait of either kind. */
const SLACK_MS = 750;

const cleanup = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function message(type, body) {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}
const text = (value) => Buffer.from(`${value}\0`);
const int16 = (value) => {
  const bytes = Buffer.alloc(2);
  bytes.writeInt16BE(value);
  return bytes;
};
const int32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};

/**
 * Answers every statement with no rows unless `reply` returns something else:
 * { rows: [{ column: "text" }] }, { error: "SQLSTATE" } or { wait: ms }. Columns are
 * text unless `types` gives another type OID.
 * While paused it accepts connections and reads nothing, as a paused server does.
 */
async function startServer(reply = () => undefined) {
  const connections = [];
  const state = { paused: false, reply, connections, statements: () => [] };
  state.statements = () => connections.flatMap((connection) => connection.statements);
  const server = createServer((socket) => {
    const connection = { socket, startup: null, statements: [], status: "I", closed: false };
    connections.push(connection);
    let buffered = Buffer.alloc(0);
    let work = Promise.resolve();
    let sql = "";
    let failed = false;
    socket.on("error", () => undefined);
    socket.on("close", () => {
      connection.closed = true;
    });
    const send = (...parts) => {
      if (!socket.destroyed) socket.write(Buffer.concat(parts));
    };
    const ready = () => send(message("Z", Buffer.from(connection.status)));
    const run = async () => {
      connection.statements.push(sql);
      const answer = (await state.reply(sql, connection)) ?? {};
      if (answer.wait) await delay(answer.wait);
      if (answer.error) {
        failed = true;
        if (connection.status === "T") connection.status = "E";
        send(
          message(
            "E",
            Buffer.concat([
              text("SERROR"),
              text(`C${answer.error}`),
              text("MSECRET_CANARY relation users"),
              Buffer.from([0]),
            ]),
          ),
        );
        return;
      }
      if (/^BEGIN\b/.test(sql)) connection.status = "T";
      if (sql === "COMMIT" || sql === "ROLLBACK") connection.status = "I";
      const rows = answer.rows ?? [];
      const columns = Object.keys(rows[0] ?? {});
      if (columns.length > 0)
        send(
          message(
            "T",
            Buffer.concat([
              int16(columns.length),
              ...columns.map((name) =>
                Buffer.concat([
                  text(name),
                  int32(0),
                  int16(0),
                  int32(answer.types?.[name] ?? 25),
                  int16(-1),
                  int32(-1),
                  int16(0),
                ]),
              ),
            ]),
          ),
        );
      for (const row of rows)
        send(
          message(
            "D",
            Buffer.concat([
              int16(columns.length),
              ...columns.map((name) =>
                Buffer.concat([int32(Buffer.byteLength(row[name])), Buffer.from(row[name])]),
              ),
            ]),
          ),
        );
      send(message("C", text(`SELECT ${rows.length}`)));
    };
    const handle = async (type, body) => {
      if (type === "X") socket.end();
      else if (type === "Q") {
        sql = body.toString("utf8", 0, body.length - 1);
        await run();
        failed = false;
        ready();
      } else if (type === "P") {
        const start = body.indexOf(0) + 1;
        sql = body.toString("utf8", start, body.indexOf(0, start));
        send(message("1", Buffer.alloc(0)));
      } else if (type === "B") send(message("2", Buffer.alloc(0)));
      else if (type === "E" && !failed) await run();
      else if (type === "S") {
        failed = false;
        ready();
      }
    };
    const drain = async () => {
      while (!state.paused) {
        if (connection.startup === null) {
          if (buffered.length < 4 || buffered.length < buffered.readInt32BE(0)) return;
          const length = buffered.readInt32BE(0);
          const pairs = buffered.toString("utf8", 8, length).split("\0");
          connection.startup = {};
          for (let i = 0; i + 1 < pairs.length && pairs[i]; i += 2)
            connection.startup[pairs[i]] = pairs[i + 1];
          buffered = buffered.subarray(length);
          send(message("R", int32(0)), message("K", Buffer.concat([int32(1), int32(1)])));
          ready();
        } else {
          if (buffered.length < 5 || buffered.length < buffered.readInt32BE(1) + 1) return;
          const length = buffered.readInt32BE(1) + 1;
          const type = buffered.toString("latin1", 0, 1);
          const body = Buffer.from(buffered.subarray(5, length));
          buffered = buffered.subarray(length);
          await handle(type, body);
        }
      }
    };
    connection.wake = () => {
      work = work.then(drain);
    };
    socket.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      connection.wake();
    });
  });
  const listen = (port) =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  await listen(0);
  const { port } = server.address();
  state.pause = () => {
    state.paused = true;
  };
  state.resume = () => {
    state.paused = false;
    for (const connection of connections) connection.wake();
  };
  state.stop = async () => {
    for (const { socket } of connections) socket.destroy();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  };
  state.restart = () => listen(port);
  state.config = {
    databaseUrl: `postgresql://api:SECRET_CANARY@127.0.0.1:${port}/editagent`,
    databaseConnectTimeoutMs: CONNECT_MS,
    databaseStatementTimeoutMs: STATEMENT_MS,
  };
  cleanup.push(state.stop);
  return state;
}

async function startPool(reply, urlParameters = "") {
  const server = await startServer(reply);
  server.config.databaseUrl += urlParameters;
  const pool = createDatabasePool(server.config);
  cleanup.push(async () => {
    server.resume();
    await pool.end();
  });
  return { server, pool };
}

async function unavailable(work) {
  const started = performance.now();
  await assert.rejects(work, (error) => {
    assert.ok(error instanceof DatabaseUnavailable, `${error?.name}: ${error?.message}`);
    assert.equal(error.message, "The database is unavailable.");
    return true;
  });
  return performance.now() - started;
}

function within(elapsed, limit) {
  assert.ok(elapsed < limit + SLACK_MS, `took ${Math.round(elapsed)}ms, limit ${limit}ms`);
}

test("a statement on an open connection fails fast when the server stops answering", async () => {
  const { server, pool } = await startPool();
  await pool.query("SELECT 1");
  server.pause();
  within(await unavailable(() => pool.query("SELECT 2")), QUERY_MS);
  assert.equal(pool.totalCount, 0, "the hung connection must not return to the pool");
  within(await unavailable(() => pool.query("SELECT 3")), CONNECT_MS);
  server.resume();
  await pool.query("SELECT 4");
});

test("waiting for a free connection is bounded", async () => {
  const { pool } = await startPool();
  const held = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
  try {
    within(await unavailable(() => pool.connect()), CONNECT_MS);
    within(await unavailable(() => pool.query("SELECT 1")), CONNECT_MS);
    assert.equal(pool.waitingCount, 0);
  } finally {
    for (const client of held) client.release();
  }
  await pool.query("SELECT 1");
});

test("a timed-out transaction cannot leak into the next request after recovery", async () => {
  const { server, pool } = await startPool();
  const client = await pool.connect();
  await client.query("BEGIN");
  server.pause();
  within(await unavailable(() => client.query("UPDATE projects SET name='x'")), QUERY_MS);
  // Repositories run this in their catch block. It must not wait a second time.
  within(await unavailable(() => client.query("ROLLBACK")), 0);
  client.release();
  server.resume();
  await pool.query("INSERT INTO projects DEFAULT VALUES");
  const [interrupted, next] = server.connections;
  assert.equal(server.connections.length, 2);
  assert.ok(!interrupted.statements.includes("INSERT INTO projects DEFAULT VALUES"));
  assert.ok(!interrupted.statements.includes("COMMIT"));
  assert.equal(next.status, "I");
});

test("a statement PostgreSQL cancels keeps its connection usable", async () => {
  const { server, pool } = await startPool((sql) =>
    sql === "SLOW" ? { error: "57014" } : undefined,
  );
  const client = await pool.connect();
  await client.query("BEGIN");
  await unavailable(() => client.query("SLOW"));
  await client.query("ROLLBACK");
  client.release();
  await pool.query("SELECT 1");
  assert.equal(server.connections.length, 1);
  assert.equal(server.connections[0].startup.statement_timeout, String(STATEMENT_MS));
});

test("a trace lookup gives up on its own when the server stops answering, and recovers", async () => {
  const parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  const server = await startServer(() => ({ rows: [{ trace_parent: parent }] }));
  const pool = createTelemetryPool(server.config);
  cleanup.push(async () => {
    server.resume();
    await pool.end();
  });
  const traces = new PostgresRenderTraces(pool);
  const lookup = () => traces.renderTraceParents(ACTOR, PROJECT);
  /** A loaded runner can miss 75 ms, which costs one trace and no more. */
  const recovers = async () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const found = await lookup().catch(() => []);
      if (found.length > 0) return assert.deepEqual(found, [parent]);
    }
    assert.fail("no lookup succeeded");
  };
  await recovers();
  assert.equal(server.connections[0].startup.statement_timeout, "100");

  // The first two wait for an answer or for a connection. The third finds no free place.
  server.pause();
  const stuck = [unavailable(lookup), unavailable(lookup)];
  const started = performance.now();
  assert.deepEqual(await lookup(), []);
  within(performance.now() - started, 0);
  for (const waited of await Promise.all(stuck)) within(waited, 120);
  assert.equal(pool.totalCount, 0, "no uncertain connection may return to the pool");
  within(await unavailable(lookup), 75);

  server.resume();
  await recovers();
});

test("ordinary SQL errors reach the repositories unchanged", async () => {
  const { pool } = await startPool((sql) => (sql === "DUP" ? { error: "23505" } : undefined));
  await assert.rejects(
    () => pool.query("DUP"),
    (error) => !(error instanceof DatabaseUnavailable) && error.code === "23505",
  );
  const client = await pool.connect();
  await assert.rejects(() => client.query("DUP"), { code: "23505" });
  client.release();
});

test("losing a checked-out connection does not end the process", async () => {
  const { server, pool } = await startPool((sql) => (sql === "HANG" ? { wait: 5_000 } : undefined));
  // node:test reports an unhandled client `error` event as a failure of this test.
  const quiet = await pool.connect();
  const busy = await pool.connect();
  await quiet.query("BEGIN");
  const running = unavailable(() => busy.query("HANG"));
  while (!server.statements().includes("HANG")) await delay(5);
  for (const { socket } of server.connections) socket.destroy();
  within(await running, 0);
  await delay(20);
  await unavailable(() => quiet.query("SELECT 1"));
  quiet.release();
  busy.release();
  await pool.query("SELECT 1");
});

test("startup migrations may outlast the request statement timeout", async () => {
  const server = await startServer((sql) => {
    if (sql.includes("CREATE TABLE")) return { wait: QUERY_MS + 300 };
    // Every migration file is already applied.
    return { rows: [{ id: "applied" }] };
  });
  const started = performance.now();
  await migrateDatabase(server.config);
  assert.ok(performance.now() - started > QUERY_MS);
  assert.equal(server.connections[0].startup.statement_timeout, undefined);
  assert.match(server.statements()[0], /^SET statement_timeout = 0; SET lock_timeout = 0;/);
  server.pause();
  within(await rejection(migrateDatabase(server.config)), CONNECT_MS);
});

async function rejection(work) {
  const started = performance.now();
  await assert.rejects(() => work);
  return performance.now() - started;
}

test("URL parameters cannot loosen the request limits, and the rest of the URL still applies", async () => {
  const { server, pool } = await startPool(
    undefined,
    "?application_name=url%20app&statement_timeout=0&query_timeout=60000" +
      "&connectionTimeoutMillis=60000&statement_timeout=90000",
  );
  await pool.query("SELECT 1");
  const { startup } = server.connections[0];
  assert.equal(startup.statement_timeout, String(STATEMENT_MS));
  assert.equal(startup.application_name, "url app");
  server.pause();
  within(await unavailable(() => pool.query("SELECT 2")), QUERY_MS);
  within(await unavailable(() => pool.query("SELECT 3")), CONNECT_MS);
});

test("URL parameters cannot put a limit back on startup migrations", async () => {
  const server = await startServer((sql) =>
    sql.includes("CREATE TABLE") ? { wait: 500 } : { rows: [{ id: "applied" }] },
  );
  server.config.databaseUrl += "?statement_timeout=100&query_timeout=100";
  await migrateDatabase(server.config);
  assert.equal(server.connections[0].startup.statement_timeout, undefined);
});

test("the job-event pool keeps its own short limits, whatever the URL says", async () => {
  const { server, pool } = await startPool(undefined, "?statement_timeout=0&query_timeout=60000");
  const publisher = new RedisJobEventPublisher(
    pool,
    "redis://127.0.0.1:1",
    createServiceLogger("api", new Writable({ write: (_chunk, _encoding, done) => done() })),
  );
  cleanup.push(() => publisher.close());
  // The first statement connects; the second hangs on the open connection.
  await assert.rejects(() => publisher.state("job"));
  assert.equal(server.connections[0].startup.statement_timeout, "250");
  server.pause();
  within(await rejection(publisher.state("job")), 250);
});

test("a transaction budget moves the client limit too, and ends with the transaction", async () => {
  const { server, pool } = await startPool((sql) =>
    sql === "SLOW" ? { wait: QUERY_MS + 300 } : undefined,
  );
  const client = await pool.connect();
  cleanup.push(() => client.release());
  await beginWithBudget(client, {
    statementTimeoutMs: QUERY_MS + 1_000,
    lockTimeoutMs: QUERY_MS + 500,
  });
  assert.equal(
    server.statements()[0],
    `BEGIN; SET LOCAL statement_timeout = ${QUERY_MS + 1_000}; SET LOCAL lock_timeout = ${QUERY_MS + 500}`,
  );
  await client.query("SLOW");
  await client.query({ text: "SLOW" });
  await client.query("COMMIT");
  within(await unavailable(() => client.query("SLOW")), QUERY_MS);
});

test("a transaction budget can be cut for the statements that follow", async () => {
  const { server, pool } = await startPool((sql) =>
    sql === "SLOW" ? { wait: QUERY_MS + 300 } : undefined,
  );
  const client = await pool.connect();
  cleanup.push(() => client.release());
  await beginWithBudget(client, { statementTimeoutMs: QUERY_MS + 1_000 });
  await client.query("SLOW");
  await changeBudget(client, { statementTimeoutMs: 300, lockTimeoutMs: 200 });
  assert.equal(
    server.statements().at(-1),
    "SET LOCAL statement_timeout = 300; SET LOCAL lock_timeout = 200",
  );
  within(await unavailable(() => client.query("SLOW")), 300 + 500);
});

test("a transaction budget is still a limit", async () => {
  const { server, pool } = await startPool();
  const client = await pool.connect();
  cleanup.push(() => client.release());
  await beginWithBudget(client, { statementTimeoutMs: 300 });
  server.pause();
  within(await unavailable(() => client.query("SELECT 1")), 300 + 500);
  for (const budget of [
    { statementTimeoutMs: 0 },
    { statementTimeoutMs: 1.5 },
    { statementTimeoutMs: 60_001 },
    { statementTimeoutMs: 1_000, lockTimeoutMs: 0 },
    { statementTimeoutMs: 1_000, lockTimeoutMs: 1_000 },
    { statementTimeoutMs: "1; DROP TABLE users" },
  ])
    await assert.rejects(() => beginWithBudget(client, budget), RangeError);
});

/** Grants pg_advisory_lock as told by the test instead of at once. */
function heldLock() {
  const waiting = [];
  return {
    waiting,
    reply: (sql) =>
      sql.includes("pg_advisory_lock")
        ? new Promise((resolve) => waiting.push(resolve))
        : undefined,
  };
}
async function until(condition) {
  const deadline = performance.now() + 10_000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, `never happened: ${condition}`);
    await delay(5);
  }
}

test("an upload lock wait outlasts the statement timeout but not an outage", async () => {
  const lock = heldLock();
  const { server, pool } = await startPool(lock.reply);
  const sessions = new PostgresUploadSessionRepository(pool, QUERY_MS + 1_000);
  const waiting = sessions.withSession(UPLOAD, async (upload) => upload);
  await until(() => lock.waiting.length === 1);
  await delay(QUERY_MS + 200);
  lock.waiting.shift()();
  assert.equal(await waiting, null);
  assert.equal(server.statements().filter((sql) => sql.includes("advisory_unlock")).length, 1);
  await pool.query("SELECT 1");
  assert.equal(server.connections.length, 1, "a released lock keeps its connection");

  let ran = false;
  const interrupted = new PostgresUploadSessionRepository(pool, 500).withSession(
    UPLOAD,
    async () => {
      ran = true;
    },
  );
  await until(() => lock.waiting.length === 1);
  server.pause();
  // The turn, the margin for lock_timeout, and the client's own grace.
  within(await unavailable(() => interrupted), 500 + 500 + 500);
  assert.equal(ran, false);
  assert.equal(pool.totalCount, 0);
});

test("a full upload gate refuses a waiter at its deadline and stays usable", async () => {
  const { pool } = await startPool();
  const sessions = new PostgresUploadSessionRepository(pool, 400);
  const finish = [];
  let started = 0;
  const holders = Array.from({ length: 4 }, () =>
    sessions.withSession(UPLOAD, async () => {
      started++;
      await new Promise((resolve) => finish.push(resolve));
    }),
  );
  await until(() => started === 4);
  const order = [];
  const began = performance.now();
  const late = sessions.withSession(UPLOAD, async () => order.push("late"));
  await assert.rejects(late, UploadSessionBusy);
  within(performance.now() - began, 400);

  const gone = new AbortController();
  const left = sessions.withSession(UPLOAD, async () => order.push("left"), gone.signal);
  const first = sessions.withSession(UPLOAD, async () => order.push("first"));
  const second = sessions.withSession(UPLOAD, async () => order.push("second"));
  gone.abort();
  await assert.rejects(left, UploadSessionBusy);
  // One place at a time: this server grants every lock at once, so two would race.
  finish.shift()();
  await Promise.all([first, second]);
  for (const end of finish) end();
  await Promise.all(holders);
  assert.deepEqual(order, ["first", "second"]);
  await assert.rejects(
    () => sessions.withSession(UPLOAD, async () => order.push("aborted"), AbortSignal.abort()),
    UploadSessionBusy,
  );
  assert.equal(order.length, 2);
});

test("HTTP: a busy upload is a retryable 503, and a caller that leaves stops waiting", async () => {
  const lock = heldLock();
  const { server, pool } = await startPool((sql) =>
    sql.includes("pg_advisory_lock") && lock.busy ? { error: "55P03" } : lock.reply(sql),
  );
  const projects = new InMemoryProjectRepository();
  await projects.save(Project.create(PROJECT, "Upload", ACTOR, instant(0n)), null);
  const app = await createApiApplication(
    {
      projects,
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      uploadSessions: new PostgresUploadSessionRepository(pool),
      clock: { now: () => instant(0n) },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => MEDIA },
      presignTtlSeconds: 900,
    },
    (use) =>
      use((request, _response, next) => {
        bindActor(request, ACTOR);
        next();
      }),
  );
  cleanup.push(() => app.close());
  await app.listen(0, "127.0.0.1");
  const url = `http://127.0.0.1:${app.getHttpServer().address().port}/projects/${PROJECT}/uploads/multipart/${UPLOAD}`;
  lock.busy = true;
  const refused = await fetch(url);
  assert.equal(refused.status, 503);
  assert.deepEqual(await refused.json(), {
    statusCode: 503,
    message: "Another request is using this upload. Try again shortly.",
  });

  lock.busy = false;
  const caller = new AbortController();
  const reading = fetch(url, { signal: caller.signal });
  await until(() => lock.waiting.length === 1);
  const waiter = server.connections.findLast((connection) => !connection.closed);
  caller.abort();
  await assert.rejects(reading, { name: "AbortError" });
  await until(() => waiter.closed);
  await until(() => pool.totalCount === 0);

  // Discarding is not abandoned with the connection.
  const discarding = new AbortController();
  const discard = fetch(url, { method: "DELETE", signal: discarding.signal });
  await until(() => lock.waiting.length === 2);
  discarding.abort();
  await assert.rejects(discard, { name: "AbortError" });
  await delay(100);
  lock.waiting[1]();
  await until(() => server.statements().some((sql) => sql.includes("advisory_unlock")));
});

test("an outage is not reported as a missing Project or a refused retry", async () => {
  const { server, pool } = await startPool();
  await server.stop();
  await unavailable(() => new PostgresCaptionEdits(pool).history(ACTOR, PROJECT, MEDIA));
  const analysis = new GetMediaAnalysis(
    { execute: async () => ({}) },
    { retry: () => pool.query("SELECT 1") },
    { findById: async () => ({ projectId: PROJECT }) },
  );
  await unavailable(() => analysis.rerun(ACTOR, MEDIA, "audio", "previous"));
});

test("HTTP requests get a safe 503 during an outage and succeed after it", async () => {
  const { server, pool } = await startPool();
  const logs = [];
  const app = await createApiApplication(
    {
      projects: new PostgresProjectRepository(pool),
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      clock: { now: () => instant(0n) },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => MEDIA },
      presignTtlSeconds: 900,
      logger: createServiceLogger(
        "api",
        new Writable({
          write(chunk, _encoding, done) {
            logs.push(chunk.toString());
            done();
          },
        }),
      ),
    },
    (use) =>
      use((request, _response, next) => {
        bindActor(request, ACTOR);
        next();
      }),
  );
  cleanup.push(() => app.close());
  await app.listen(0, "127.0.0.1");
  const url = `http://127.0.0.1:${app.getHttpServer().address().port}/projects`;
  const get = async () => {
    const started = performance.now();
    const response = await fetch(url, { headers: { "x-request-id": "outage-1" } });
    return { response, elapsed: performance.now() - started, body: await response.json() };
  };
  const refused = async (limit) => {
    const { response, elapsed, body } = await get();
    assert.equal(response.status, 503);
    assert.match(response.headers.get("content-type"), /application\/problem\+json/);
    assert.deepEqual(body, {
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: "The service is temporarily unavailable. Try again shortly.",
      traceId: "outage-1",
    });
    within(elapsed, limit);
  };

  assert.equal((await get()).response.status, 200);
  server.pause();
  // More requests than connections: one hangs on the open connection, others
  // connect or queue. None may wait for both.
  await Promise.all(Array.from({ length: 25 }, () => refused(QUERY_MS)));
  await refused(CONNECT_MS);
  server.resume();
  assert.equal((await get()).response.status, 200);

  await server.stop();
  await refused(CONNECT_MS);
  await server.restart();
  assert.equal((await get()).response.status, 200);

  const failures = logs.map((line) => JSON.parse(line)).filter((line) => line.status === 503);
  assert.equal(failures.length, 27);
  assert.ok(failures.every((line) => line.errorCode === "database_unavailable"));
  assert.doesNotMatch(logs.join(""), /SECRET_CANARY|ECONNREFUSED|timeout|postgresql:/);
});

test("a signed-in request during an outage is classified like any other", async () => {
  const session = { live: () => ({ rows: [{ live: "t" }], types: { live: 16 } }) };
  const { server, pool } = await startPool((sql) =>
    sql.includes("AS live") ? session.live() : undefined,
  );
  const logs = [];
  const tokens = new JwtSessionTokens("outage-test-secret-outage-test-secret");
  const app = await createApiApplication(
    {
      projects: new PostgresProjectRepository(pool),
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      clock: { now: () => instant(0n) },
      ids: { next: () => PROJECT },
      mediaIds: { next: () => MEDIA },
      presignTtlSeconds: 900,
      logger: createServiceLogger(
        "api",
        new Writable({
          write(chunk, _encoding, done) {
            logs.push(chunk.toString());
            done();
          },
        }),
      ),
    },
    // The API's own authentication, so the request fails in the session lookup.
    (use) => use(authenticateRequest(tokens, new PostgresRefreshSessionRepository(pool), () => 0n)),
  );
  cleanup.push(() => app.close());
  await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const { token } = await tokens.issueAccess(ACTOR, UPLOAD, 0n);
  const get = (route) =>
    fetch(`${base}${route}`, {
      headers: { cookie: `editagent_access=${token}`, "x-request-id": "outage-2" },
    });
  const failures = () =>
    logs
      .map((line) => JSON.parse(line))
      .filter((line) => line.message === "request.failed")
      .map((line) => `${line.status} ${line.errorCode}`);

  assert.equal((await get("/projects")).status, 200);
  await server.stop();
  const refused = await get("/projects");
  assert.equal(refused.status, 503);
  assert.match(refused.headers.get("content-type"), /application\/problem\+json/);
  assert.deepEqual(await refused.json(), {
    type: "about:blank",
    title: "Service Unavailable",
    status: 503,
    detail: "The service is temporarily unavailable. Try again shortly.",
    traceId: "outage-2",
  });
  assert.deepEqual(failures(), ["503 database_unavailable"]);
  assert.equal((await get("/health")).status, 200, "a public route needs no session");

  // A lookup that fails for another reason is not an outage.
  await server.restart();
  session.live = () => ({ error: "42P01" });
  assert.equal((await get("/projects")).status, 503);
  assert.deepEqual(failures(), ["503 database_unavailable", "503 http_server_error"]);
  assert.doesNotMatch(logs.join(""), /SECRET_CANARY|ECONNREFUSED|42P01|postgresql:/);
});
