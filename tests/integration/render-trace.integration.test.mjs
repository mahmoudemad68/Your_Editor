/**
 * US-608: who may join the trace of an agent run, and what a slow lookup costs, against real
 * PostgreSQL. HTTP, sessions, CSRF, the timeline, render admission and the lookup are the real
 * ones; only the queue is in memory. The last test starts the API process itself, with Redis.
 *
 * The database belongs to this file. DATABASE_URL names the server.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { Writable } from "node:stream";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { captureTelemetry } from "../../packages/shared/dist/telemetry-testing.js";
import { controlledTime } from "./support/controlled-time.mjs";
import { memoryLedger } from "./support/memory-ledger.mjs";

const { performance, URL } = globalThis;
const api = path.resolve(import.meta.dirname, "../../apps/api");
const require = createRequire(path.join(api, "package.json"));
const { Pool } = require("pg");
const { createUuidV7, instant, mediaAssetId, userId } = require("@editagent/domain");
const { PostgresJobRepository } = require("@editagent/job-queue");
const { createServiceLogger } = require("@editagent/shared");
const { GetMediaDetails } = require("./dist/application/media-details.js");
const {
  InMemoryMediaAssetRepository,
} = require("./dist/application/in-memory-media-repository.js");
const { MemoryObjectStorage } = require("./dist/application/memory-object-storage.js");
const { TimelineEditor } = require("./dist/application/timeline-editor.js");
const { TimelineExports } = require("./dist/application/timeline-exports.js");
const { createApiApplication } = require("./dist/create-api-application.js");
const { issueSessionAccess } = require("./dist/fixtures/access-session.js");
const { silenceTimeline } = require("./dist/fixtures/silence-timeline.js");
const {
  createDatabasePool,
  createTelemetryPool,
  migrateDatabase,
} = require("./dist/infrastructure/database-pool.js");
const { JwtSessionTokens } = require("./dist/infrastructure/jwt-session-tokens.js");
const {
  PostgresRefreshSessionRepository,
} = require("./dist/infrastructure/postgres-identity-repository.js");
const {
  PostgresProjectRepository,
} = require("./dist/infrastructure/postgres-project-repository.js");
const { PostgresRenderTraces } = require("./dist/infrastructure/postgres-render-traces.js");
const { PostgresTimelineRenders } = require("./dist/infrastructure/postgres-timeline-renders.js");
const { PostgresTimelineStore } = require("./dist/infrastructure/postgres-timeline-store.js");

const newId = () => createUuidV7(Date.now(), randomBytes(10));
const now = () => instant(BigInt(Date.now()));
const JWT_SECRET = "render-trace-test-secret-of-32-characters";
const RENDER_VERSION = "d".repeat(64);
/** What the agent worker allows for its whole render request. */
const WORKER_DEADLINE_MS = 4000;
const LOOKUP_SQL = "SELECT r.trace_parent FROM agent_runs r%";
/** Text of a caller. None of it may reach a span, a metric or a job. */
const CANARY = "PRIVATE-CANARY";

const tokens = new JwtSessionTokens(JWT_SECRET);
const [OWNER, EDITOR, STRANGER] = [0, 1, 2].map(() => userId(newId()));
let telemetry, admin, config, pool, sessions, first, second;

before(async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL must name a PostgreSQL server");
  const url = new URL(process.env.DATABASE_URL);
  admin = new Pool({ connectionString: url.href, max: 2 });
  const name = `editagent_render_trace_${process.pid}`;
  await admin.query(`CREATE DATABASE ${name}`);
  url.pathname = `/${name}`;
  config = {
    databaseUrl: url.href,
    databaseConnectTimeoutMs: 2_000,
    databaseStatementTimeoutMs: 4_000,
  };
  await migrateDatabase(config);
  pool = createDatabasePool(config);
  sessions = new PostgresRefreshSessionRepository(pool);
  for (const user of [OWNER, EDITOR, STRANGER])
    await pool.query(
      "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES($1,$2,'$argon2id$fixture',1,1)",
      [user, `${user}@example.test`],
    );
  first = await project();
  second = await project();
  telemetry = captureTelemetry("test");
});
after(async () => {
  await telemetry?.stop();
  await pool?.end();
  if (config !== undefined)
    await admin.query(
      `DROP DATABASE ${new URL(config.databaseUrl).pathname.slice(1)} WITH (FORCE)`,
    );
  await admin?.end();
});

/** A project of OWNER with EDITOR as a member, and a timeline that can be rendered. */
async function project() {
  const id = newId();
  const timeline = newId();
  const { snapshot, sha256 } = ownTimeline(id, timeline);
  await pool.query("INSERT INTO projects(id,name,created_at,updated_at) VALUES($1,$2,1,1)", [
    id,
    CANARY,
  ]);
  for (const [user, role] of [
    [OWNER, "owner"],
    [EDITOR, "editor"],
  ])
    await pool.query(
      "INSERT INTO project_memberships(project_id,user_id,role,created_at) VALUES($1,$2,$3,1)",
      [id, user, role],
    );
  await pool.query(
    "INSERT INTO editing_timelines(id,project_id,snapshot,state_sha256) VALUES($1,$2,$3::jsonb,$4)",
    [timeline, id, JSON.stringify(snapshot), sha256],
  );
  return { id, timeline, sha256 };
}

function ownTimeline(projectId, timelineId) {
  const { Timeline } = require("@editagent/domain");
  const { contentHash } = require("@editagent/tool-sdk");
  const base = silenceTimeline().timeline.toSnapshot();
  const snapshot = Timeline.restore({
    ...base,
    id: timelineId,
    projectId,
    tracks: base.tracks.map((track) => ({ ...track, timelineId })),
  }).toSnapshot();
  return { snapshot, sha256: contentHash(snapshot) };
}

/** A run of OWNER whose render is requested and not admitted, unless `state` says else. */
async function waitingRun(projectId, state = {}) {
  const run = newId();
  const trace = randomBytes(16).toString("hex");
  const row = { state: "Rendering", outcome: "running", job: null, traced: true, ...state };
  await pool.query(
    `INSERT INTO agent_runs(id,project_id,actor_id,admission_key,state,correlation_id,
      request_correlation_sha256,created_at_ms,updated_at_ms,deadline_at_ms,trace_parent)
     VALUES($1,$2,$3,$4,$5,$6,$4,1,1,2,$7)`,
    [
      run,
      projectId,
      OWNER,
      randomBytes(32).toString("hex"),
      row.state,
      newId(),
      row.traced ? `00-${trace}-aaaaaaaaaaaaaaaa-01` : null,
    ],
  );
  await pool.query(
    `INSERT INTO agent_loop_sessions(run_id,schema_version,configuration,profile_sha256,
      render_receipt_id,render_outcome,render_job_id) VALUES($1,'1.0.0','{}',$2,$3,$4,$5)`,
    [run, "e".repeat(64), row.outcome === null ? null : newId(), row.outcome, row.job],
  );
  return trace;
}

const spanOfWorker = "00f067aa0ba902b7";
const parentIn = (trace) => ({
  traceparent: `00-${trace}-${spanOfWorker}-01`,
  tracestate: `vendor=${CANARY}`,
  baggage: `note=${CANARY}`,
  "x-request-id": CANARY,
});
async function signIn(user) {
  const { token } = await issueSessionAccess(tokens, sessions, user, now());
  return { cookie: `editagent_access=${token}; editagent_csrf=csrf`, "x-editagent-csrf": "csrf" };
}

/** The application as main.ts composes it for these requests, with `lookups` for the traces. */
async function serve(t, lookups) {
  const ledger = memoryLedger();
  const deps = {
    jobs: new PostgresJobRepository(pool),
    queue: ledger.queue,
    now,
    newAttemptId: newId,
    supervisor: { run: async () => undefined },
  };
  const projects = new PostgresProjectRepository(pool);
  const media = new InMemoryMediaAssetRepository();
  const objects = new MemoryObjectStorage();
  const editor = new TimelineEditor(
    projects,
    new GetMediaDetails(projects, media),
    new PostgresTimelineStore(pool),
    {},
    { now },
    newId,
  );
  const app = await createApiApplication({
    projects,
    media,
    objects,
    clock: { now },
    ids: { next: newId },
    mediaIds: { next: () => mediaAssetId(newId()) },
    presignTtlSeconds: 60,
    logger: createServiceLogger("api", new Writable({ write: (_c, _e, done) => done() })),
    renderTraces: new PostgresRenderTraces(lookups),
    timelineExports: new TimelineExports(
      projects,
      editor,
      new PostgresTimelineRenders(pool, deps, RENDER_VERSION),
      objects,
      async () => ({ url: "" }),
    ),
    auth: {
      tokens,
      sessions,
      now: () => BigInt(Date.now()),
      cookieSecure: false,
      trustedOrigins: [],
      trustedProxies: [],
    },
  });
  await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  return (target, headers) => sendRender(origin, target, headers);
}

async function sendRender(origin, target, headers) {
  const started = Date.now();
  const response = await fetch(
    `${origin}/projects/${target.id}/timelines/${target.timeline}/render`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        stateSha256: target.sha256,
        requestId: `req_${randomBytes(16).toString("hex")}`,
      }),
    },
  );
  const body = await response.json();
  return { status: response.status, body, waited: Date.now() - started };
}

const serverSpans = () => telemetry.spans().filter((span) => span.kind === 1);
const jobsOf = async (target) =>
  (await pool.query("SELECT id,trace_parent FROM jobs WHERE subject_id=$1", [target.id])).rows;
/** What a client can see of an answer, without the ids and times that always differ. */
const visible = ({ status, body }) => {
  const { jobId: _job, updatedAt: _at, traceId: _trace, ...rest } = body;
  return { status, rest };
};

test("only the owner of a waiting run joins its trace, and nobody's answer depends on it", async (t) => {
  // The clock of the time limits stands still, so a slow machine cannot turn a match into a miss.
  controlledTime(t);
  const lookups = { count: 0, connect: () => ((lookups.count += 1), pool.connect()) };
  const render = await serve(t, lookups);
  const trace = await waitingRun(first.id);
  const inactive = await project();
  const { "x-editagent-csrf": _csrf, ...withoutCsrf } = await signIn(OWNER);
  const cases = [
    ["the owner of the run", first, await signIn(OWNER), trace, 201, 1, true],
    ["another member of the project", first, await signIn(EDITOR), trace, 201, 1],
    ["the owner, for another project", second, await signIn(OWNER), trace, 201, 1],
    ["someone outside the project", first, await signIn(STRANGER), trace, 404, 1],
    ["nobody", first, {}, trace, 401, 0],
    ["a forged token", first, { authorization: "Bearer forged" }, trace, 401, 0],
    ["the owner without the CSRF header", first, withoutCsrf, trace, 403, 0],
  ];
  for (const [title, state] of [
    ["a run that is planning", { state: "Planning", outcome: null }],
    ["a finished run", { state: "Completed", outcome: "succeeded" }],
    ["a run whose render ended", { outcome: "failed" }],
    ["a run whose render has its job", { job: newId() }],
  ])
    cases.push([
      title,
      inactive,
      await signIn(OWNER),
      await waitingRun(inactive.id, state),
      201,
      1,
    ]);
  await waitingRun(inactive.id, { traced: false });
  cases.push(["a run without a trace", inactive, await signIn(OWNER), trace, 201, 1]);

  for (const [title, target, headers, claimed, status, count, joins = false] of cases) {
    const plain = await render(target, headers);
    const known = new Set((await jobsOf(target)).map((job) => job.id));
    telemetry.reset();
    lookups.count = 0;
    const claiming = await render(target, { ...headers, ...parentIn(claimed) });
    assert.equal(claiming.status, status, title);
    assert.deepEqual(visible(claiming), visible(plain), title);
    assert.equal(lookups.count, count, title);

    const [span, ...others] = serverSpans();
    assert.equal(others.length, 0, title);
    assert.equal(span.spanContext().traceId === claimed, joins, title);
    assert.equal(span.parentSpanContext?.spanId, joins ? spanOfWorker : undefined, title);
    // The job is admitted as without the header, and it is in the trace of its request.
    const admitted = (await jobsOf(target)).filter((job) => !known.has(job.id));
    assert.equal(admitted.length, status === 201 ? 1 : 0, title);
    for (const job of admitted)
      assert.equal(job.trace_parent.split("-")[1], span.spanContext().traceId, title);
    const exported = JSON.stringify(
      telemetry.spans().map((each) => [each.name, each.attributes, each.events, each.status]),
    );
    for (const secret of [CANARY, "editagent_", "csrf", "Bearer", "SELECT", "aaaaaaaaaaaaaaaa"])
      assert.equal(exported.includes(secret), false, `${title}: ${secret}`);
  }
  const metrics = await telemetry.metricsText();
  for (const secret of [CANARY, trace, OWNER, first.id])
    assert.equal(metrics.includes(secret), false);
});

test("a blocked lookup costs a render no more than its budget, and the pool recovers", async (t) => {
  const traces = createTelemetryPool(config);
  let open = true;
  const close = async () => {
    if (open) await traces.end();
    open = false;
  };
  t.after(close);
  const render = await serve(t, traces);
  const trace = await waitingRun(second.id);
  const headers = { ...(await signIn(OWNER)), ...parentIn(trace) };
  /** Real limits on a machine under load can miss a match, which costs one trace and no more. */
  const joins = async () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      telemetry.reset();
      assert.equal((await render(second, headers)).status, 201);
      if (serverSpans()[0].spanContext().traceId === trace) return;
    }
    assert.fail("no render joined the trace of its run");
  };
  const lookupsInDatabase = async () =>
    (
      await admin.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE state='active' AND query LIKE $1",
        [LOOKUP_SQL],
      )
    ).rows[0].n;
  await joins();
  const { max, connectionTimeoutMillis, statement_timeout } = pool.options;

  const blocker = await pool.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE agent_loop_sessions IN ACCESS EXCLUSIVE MODE");
    // More renders than lookups that may run at a time.
    for (let round = 0; round < 3; round += 1) {
      telemetry.reset();
      const answers = await Promise.all([1, 2, 3, 4, 5].map(() => render(second, headers)));
      for (const { status, waited } of answers) {
        assert.equal(status, 201);
        assert.ok(waited < WORKER_DEADLINE_MS, `${waited}ms`);
      }
      assert.equal(serverSpans().length, 5);
      for (const span of serverSpans()) {
        assert.equal(span.parentSpanContext, undefined);
        assert.notEqual(span.spanContext().traceId, trace);
      }
      assert.ok(traces.totalCount <= 2, `${traces.totalCount} connections`);
      assert.equal(traces.waitingCount, 0);
    }
    // The table is still locked, so only a cancelled statement can be gone.
    const deadline = performance.now() + 5_000;
    while ((await lookupsInDatabase()) > 0) {
      assert.ok(performance.now() < deadline, "PostgreSQL still runs an abandoned lookup");
      await delay(20);
    }
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  await joins();
  assert.deepEqual(
    [pool.options.max, pool.options.connectionTimeoutMillis, pool.options.statement_timeout],
    [max, connectionTimeoutMillis, statement_timeout],
  );
  assert.deepEqual([max, connectionTimeoutMillis, statement_timeout], [10, 2_000, 4_000]);
  await close();
  assert.equal(traces.totalCount, 0);
});

test("the API process ignores the removed trust setting and closes its lookups", async (t) => {
  const received = [];
  const collector = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      response.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise((resolve) => collector.listen(0, "127.0.0.1", resolve));
  t.after(() => collector.close());
  const port = await freePort();
  const child = spawn(process.execPath, ["dist/main.js"], {
    cwd: api,
    // Nothing else of this environment reaches the process.
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: config.databaseUrl,
      REDIS_URL: process.env.REDIS_URL,
      HOST: "127.0.0.1",
      PORT: String(port),
      AUTH_JWT_SECRET: JWT_SECRET,
      AUTH_COOKIE_SECURE: "false",
      EDITAGENT_RENDER_VERSION: RENDER_VERSION,
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_PUBLIC_ENDPOINT: "http://127.0.0.1:1",
      S3_BUCKET: "media",
      S3_ACCESS_KEY_ID: "test",
      S3_SECRET_ACCESS_KEY: "test",
      S3_REGION: "us-east-1",
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${collector.address().port}`,
      OTEL_BSP_SCHEDULE_DELAY: "50",
      EDITAGENT_TRUST_TRACEPARENT: "true",
    },
    stdio: "ignore",
  });
  const exited = once(child, "exit");
  t.after(() => child.kill("SIGKILL"));
  const origin = `http://127.0.0.1:${port}`;
  const ready = performance.now() + 60_000;
  while (!(await fetch(`${origin}/ready`).catch(() => undefined))?.ok) {
    assert.equal(child.exitCode, null, "the API ended during its start");
    assert.ok(performance.now() < ready, "the API did not become ready");
    await delay(100);
  }

  const target = await project();
  const trace = await waitingRun(target.id);
  const forged = randomBytes(16).toString("hex");
  const owner = await signIn(OWNER);
  const get = async (route, headers) => {
    const response = await fetch(origin + route, { headers });
    await response.text();
    return response.status;
  };
  assert.equal(await get("/projects", parentIn(forged)), 401);
  assert.equal(await get("/projects", { ...owner, ...parentIn(forged) }), 200);
  const render = await sendRender(origin, target, { ...owner, ...parentIn(forged) });
  assert.equal(render.status, 201);
  // The right trace, on the status poll of the worker.
  assert.equal(
    await get(`/projects/${target.id}/exports/${render.body.jobId}`, {
      ...owner,
      ...parentIn(trace),
    }),
    200,
  );
  const spans = () =>
    received.flatMap(({ resourceSpans }) =>
      resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap((scope) => scope.spans)),
    );
  const requests = () => spans().filter((span) => span.kind === 2);
  await until(() => requests().length >= 4);
  for (const span of requests()) {
    assert.ok(!span.parentSpanId, span.name);
    assert.ok(![forged, trace].includes(span.traceId), span.name);
  }
  // A valid agent render still joins.
  let joined;
  for (let attempt = 0; attempt < 50 && joined === undefined; attempt += 1) {
    const seen = requests().length;
    const own = await sendRender(origin, target, { ...owner, ...parentIn(trace) });
    assert.equal(own.status, 201);
    await until(() => requests().length > seen);
    joined = requests().find((span) => span.traceId === trace);
  }
  assert.equal(joined?.parentSpanId, spanOfWorker);
  assert.equal(joined.name, "POST /projects/:projectId/timelines/:timelineId/render");
  assert.equal(JSON.stringify(received).includes(CANARY), false);

  child.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
});

async function until(done) {
  const deadline = performance.now() + 10_000;
  while (!done()) {
    assert.ok(performance.now() < deadline, "the spans did not arrive");
    await delay(20);
  }
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
