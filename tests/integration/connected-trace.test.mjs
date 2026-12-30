/**
 * US-608 AC1: one trace runs from an API request to every worker job that follows from it.
 *
 * The HTTP application with its default trust, request authentication, run and render admission,
 * publication, job lifecycle, envelope code and both consumers are the real ones. PostgreSQL and Redis are in memory (see memory-ledger.mjs) and spans go to
 * an in-memory exporter, so the test needs no service. The Python consumer runs as its own
 * process. The SQL itself runs in the integration tests of each package.
 */
/* global AbortController, performance, setImmediate */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { Writable } from "node:stream";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import { AuthenticatedTimelineRenderPort } from "../../workers/agent-worker/dist/render-port.js";
import { silenceTimeline } from "../../apps/api/dist/fixtures/silence-timeline.js";
import { GetMediaDetails } from "../../apps/api/dist/application/media-details.js";
import { TimelineEditor } from "../../apps/api/dist/application/timeline-editor.js";
import { TimelineExports } from "../../apps/api/dist/application/timeline-exports.js";
import { InMemoryMediaAssetRepository } from "../../apps/api/dist/application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "../../apps/api/dist/application/in-memory-project-repository.js";
import { MemoryObjectStorage } from "../../apps/api/dist/application/memory-object-storage.js";
import { createApiApplication } from "../../apps/api/dist/create-api-application.js";
import { JwtSessionTokens } from "../../apps/api/dist/infrastructure/jwt-session-tokens.js";
import { PostgresRenderTraces } from "../../apps/api/dist/infrastructure/postgres-render-traces.js";
import { PostgresTimelineRenders } from "../../apps/api/dist/infrastructure/postgres-timeline-renders.js";
import { PostgresUploadPublication } from "../../apps/api/dist/infrastructure/postgres-upload-publication.js";
import {
  PostgresAgentRuns,
  consumeControlledAgentRuns,
  createControlledReplayPermit,
} from "../../packages/agent-core/dist/index.js";
import { PostgresAnalysis } from "../../packages/analysis-core/dist/index.js";
import {
  createUuidV7,
  instant,
  mediaAssetId,
  mediaStorageKey,
  Project,
  userId,
} from "../../packages/domain/dist/index.js";
import {
  enqueueJob,
  PostgresJobRepository,
  runNextJob,
} from "../../packages/job-queue/dist/index.js";
import { createServiceLogger } from "../../packages/shared/dist/index.js";
import { captureTelemetry } from "../../packages/shared/dist/telemetry-testing.js";
import { controlledTime, deferred, LOOKUP_DEADLINE_MS } from "./support/controlled-time.mjs";
import { insertedRow, memoryLedger } from "./support/memory-ledger.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const id = (n) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = userId(id(1));
/** The timeline of the run. Its project is the project of every test here. */
const { timeline: TIMELINE, stateSha256: TIMELINE_SHA256 } = silenceTimeline();
const PROJECT = TIMELINE.projectId;
const RENDER_PATH = `/projects/${PROJECT}/timelines/${TIMELINE.id}/render`;
const FOREIGN_TRACE = "00-11111111111111111111111111111111-2222222222222222-01";
const quiet = () => createServiceLogger("api", new Writable({ write: (_c, _e, done) => done() }));
let sequence = 0;
const newId = () => createUuidV7(Date.now(), Buffer.from(String(sequence++).padStart(10, "0")));

let telemetry;
before(() => {
  telemetry = captureTelemetry("test");
});
after(() => telemetry.stop());
beforeEach(() => telemetry.reset());

function jobDeps(ledger, run = async () => undefined) {
  return {
    jobs: new PostgresJobRepository(ledger.pool),
    queue: ledger.queue,
    now: () => instant(BigInt(Date.now())),
    newAttemptId: newId,
    supervisor: { run },
  };
}

const tokens = new JwtSessionTokens("connected-trace-test-secret-of-32-characters");
/** The headers of a signed-in browser, which are also those that the agent worker is given. */
async function signIn(actor = OWNER) {
  const { token } = await tokens.issueAccess(actor, newId(), BigInt(Date.now()));
  return { cookie: `editagent_access=${token}; editagent_csrf=csrf`, "x-editagent-csrf": "csrf" };
}

/** The application as main.ts composes it. No option about traces is set. */
async function serve(t, composition) {
  const projects = new InMemoryProjectRepository();
  await projects.save(Project.create(PROJECT, "Private name", OWNER, instant(1n)), null);
  const app = await createApiApplication({
    projects,
    clock: { now: () => instant(BigInt(Date.now())) },
    ids: { next: () => PROJECT },
    media: new InMemoryMediaAssetRepository(),
    objects: new MemoryObjectStorage(),
    mediaIds: { next: () => mediaAssetId(newId()) },
    presignTtlSeconds: 60,
    logger: quiet(),
    auth: {
      tokens,
      sessions: { isSessionLive: async () => true, writeWhileLive: async () => true },
      now: () => BigInt(Date.now()),
      cookieSecure: false,
      trustedOrigins: [],
      trustedProxies: [],
    },
    ...composition,
  });
  await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  return `http://127.0.0.1:${app.getHttpServer().address().port}`;
}

/** Render admission as main.ts composes it, on the timeline above. */
async function renderAdmission(pool, deps) {
  const projects = new InMemoryProjectRepository();
  await projects.save(Project.create(PROJECT, "Private name", OWNER, instant(1n)), null);
  const editor = new TimelineEditor(
    projects,
    new GetMediaDetails(projects, new InMemoryMediaAssetRepository()),
    { load: async () => ({ timeline: TIMELINE, stateSha256: TIMELINE_SHA256 }) },
    {},
    { now: deps.now },
    newId,
  );
  const renders = new PostgresTimelineRenders(pool, deps, "d".repeat(64));
  return new TimelineExports(projects, editor, renders, new MemoryObjectStorage(), async () => ({
    url: "",
  }));
}
/** The statement of the render producer that locks the timeline and its project. */
const admitsRender = (sql) => sql.includes("FROM editing_timelines t JOIN projects p");
/** The statement that finds the traces of the runs that wait for a render. */
const readsRenderTraces = (sql) => sql.startsWith("SELECT r.trace_parent FROM agent_runs r");

const spanId = (span) => span.spanContext().spanId;
/** Every span is in one trace, and every parent except the root's is one of them. */
function assertConnected(spans, rootName) {
  assert.equal(new Set(spans.map((span) => span.spanContext().traceId)).size, 1);
  const known = new Set(spans.map(spanId));
  const roots = spans.filter((span) => !span.parentSpanContext);
  assert.deepEqual(
    roots.map((span) => span.name),
    [rootName],
  );
  for (const span of spans)
    if (span.parentSpanContext) assert.ok(known.has(span.parentSpanContext.spanId), span.name);
}
const named = (spans, name) => {
  const found = spans.filter((span) => span.name === name);
  assert.equal(found.length, 1, name);
  return found[0];
};
const isChild = (child, parent) =>
  assert.equal(child.parentSpanContext?.spanId, spanId(parent), `${child.name} < ${parent.name}`);

test("one agent run is one connected trace from the API request to every worker job", async (t) => {
  let run;
  const permit = createControlledReplayPermit({
    nodeEnvironment: "test",
    runtime: "development",
    qualification: "isolated-v1",
  });
  const ledger = memoryLedger((sql, values) => {
    if (sql.includes("project_memberships")) return [{ role: "owner" }];
    if (sql.endsWith("AS now")) return [{ now: "2" }];
    if (sql.includes("INSERT INTO agent_runs")) {
      run = {
        ...insertedRow(sql, values),
        state: "Pending",
        revision: 0,
        sequence: 0,
        checkpoint: 0,
        generation: 0,
        stop_reason: null,
        created_at_ms: "1",
        updated_at_ms: "1",
        deadline_at_ms: "120001",
        runtime_driver: "infrastructure-v1",
        planning_stop_reason: null,
        tool_attempts: 0,
      };
      return [run];
    }
    if (sql.startsWith("SELECT project_id,correlation_id,trace_parent FROM agent_runs"))
      return [run];
    if (readsRenderTraces(sql)) {
      assert.deepEqual(values, [PROJECT, OWNER]);
      return run.state === "Rendering" ? [{ trace_parent: run.trace_parent }] : [];
    }
    // The admission check of the render port.
    if (sql.includes("s.render_outcome='running'")) return [{ id: run.id }];
    if (admitsRender(sql)) return [{ id: TIMELINE.id }];
    // finishedUsage
    if (sql.includes("AS receipts"))
      return [
        {
          state: "Completed",
          receipts: [
            { usage: { inputTokens: 900, outputTokens: 100 }, estimatedCostMicros: 2500 },
            { usage: { inputTokens: null, outputTokens: null }, estimatedCostMicros: 500 },
          ],
        },
      ];
    return [];
  });
  const runs = new PostgresAgentRuns(ledger.pool, permit);
  const deps = jobDeps(ledger);
  // The slowest lookup that still counts: its answer arrives 1 ms before the deadline.
  const time = controlledTime(t);
  const lookups = {
    connect: async () => ({
      release() {},
      async query(sql, values) {
        assert.ok(readsRenderTraces(sql));
        await new Promise((resolve) => setImmediate(resolve));
        time.advance(LOOKUP_DEADLINE_MS - 1);
        return ledger.pool.query(sql, values);
      },
    }),
  };
  const origin = await serve(t, {
    agentRuns: runs,
    renderTraces: new PostgresRenderTraces(lookups),
    timelineExports: await renderAdmission(ledger.pool, deps),
  });

  const response = await fetch(`${origin}/projects/${PROJECT}/agent-runs`, {
    method: "POST",
    headers: { ...(await signIn()), "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "connected-trace-0001" }),
  });
  assert.equal(response.status, 201, await response.clone().text());

  // The worker finds the run in the database long after the request ended.
  runs.unheldIds = async () => [];
  runs.deliverableIds = async () => (run.state === "Pending" ? [run.id] : []);
  const port = new AuthenticatedTimelineRenderPort(
    ledger.pool,
    ledger.queue,
    origin,
    signIn,
    permit,
  );
  const stop = new AbortController();
  const errors = [];
  await consumeControlledAgentRuns(
    runs,
    ledger.queue,
    stop.signal,
    () => errors.push("consumer"),
    async (_runs, runId, signal) => {
      await enqueueJob(deps, {
        id: newId(),
        queueName: "tools-render",
        jobType: "tool.execute.v1",
        idempotencyKey: `tool:${runId}`,
        payload: { schemaVersion: 1 },
        subject: { kind: "project", projectId: PROJECT },
        timeoutMs: 1000,
        maxAttempts: 1,
        backoffBaseMs: 10,
      });
      run.state = "Rendering";
      await port.start(
        { runId, projectId: PROJECT, actorId: OWNER, receiptId: newId(), timeline: TIMELINE },
        signal,
      );
      run.state = "Completed";
      setImmediate(() => stop.abort());
    },
    1,
  );
  assert.deepEqual(errors, []);
  assert.equal(await runNextJob(deps, "tools-render", {}), "done");
  assert.equal(await runNextJob(deps, "render-remotion-v1", {}), "done");

  const spans = telemetry.spans();
  const request = named(spans, "POST /projects/:projectId/agent-runs");
  assertConnected(spans, request.name);
  const enqueued = named(spans, "enqueue agent.run.v1");
  const agent = named(spans, "process agent.run.v1");
  const tool = named(spans, "enqueue tool.execute.v1");
  const render = named(spans, "POST /projects/:projectId/timelines/:timelineId/render");
  isChild(enqueued, request);
  isChild(agent, enqueued);
  isChild(tool, agent);
  isChild(named(spans, "process tool.execute.v1"), tool);
  isChild(render, agent);
  isChild(named(spans, "enqueue render.remotion"), render);
  isChild(named(spans, "process render.remotion"), named(spans, "enqueue render.remotion"));
  assert.equal(ledger.jobs.size, 3);
  assert.equal(spans.filter((span) => span.name.startsWith("process ")).length, ledger.jobs.size);
  // The run id is on the trace and on no metric.
  assert.equal(agent.attributes["messaging.message.id"], run.id);
  const metrics = await telemetry.metricsText();
  assert.match(metrics, /editagent_agent_run_tokens_sum\{outcome="Completed"\} 1000\n/);
  assert.match(
    metrics,
    /editagent_agent_run_estimated_cost_usd_sum\{outcome="Completed"\} 0\.003\n/,
  );
  assert.match(
    metrics,
    /editagent_job_transitions_total\{job_type="render\.remotion",state="finished"\} 1\n/,
  );
  assert.equal(metrics.includes(run.id), false);
  assert.equal(metrics.includes(PROJECT), false);
});

const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const RUN_SPAN = "00f067aa0ba902b7";

/** An API with one agent run in RUN_TRACE that waits for its render, unless `traces` says else. */
async function serveRenders(t, traces = async () => [`00-${RUN_TRACE}-aaaaaaaaaaaaaaaa-01`]) {
  const lookups = [];
  const ledger = memoryLedger((sql) => (admitsRender(sql) ? [{ id: TIMELINE.id }] : []));
  const origin = await serve(t, {
    renderTraces: {
      renderTraceParents: async (...caller) => {
        lookups.push(caller);
        return traces();
      },
    },
    timelineExports: await renderAdmission(ledger.pool, jobDeps(ledger)),
  });
  const render = async (headers, path = RENDER_PATH) => {
    telemetry.reset();
    lookups.length = 0;
    const response = await fetch(origin + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        stateSha256: TIMELINE_SHA256,
        requestId: `req_${newId().replaceAll("-", "")}`,
      }),
    });
    await response.text();
    const server = telemetry.spans().filter((span) => span.kind === 1);
    assert.equal(server.length, 1);
    return { status: response.status, span: server[0], lookups: [...lookups] };
  };
  return { ledger, render, origin };
}
const isNewRoot = (span) => {
  assert.equal(span.parentSpanContext, undefined);
  assert.notEqual(span.spanContext().traceId, RUN_TRACE);
  assert.equal(FOREIGN_TRACE.includes(span.spanContext().traceId), false);
};

/** The switch that once made the API trust every caller. A deployment may still set it. */
function withStaleTrustSetting(t) {
  const name = "EDITAGENT_TRUST_TRACEPARENT";
  const before = process.env[name];
  process.env[name] = "true";
  t.after(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

for (const stale of [false, true])
  test(`only the render request of a waiting agent run may name its parent span${stale ? ", also with the removed trust setting" : ""}`, async (t) => {
    if (stale) withStaleTrustSetting(t);
    const { render, ledger, origin } = await serveRenders(t);
    const traceparent = `00-${RUN_TRACE}-${RUN_SPAN}-01`;
    const own = await render({
      ...(await signIn()),
      traceparent,
      tracestate: "vendor=forged",
      baggage: "note=forged",
    });
    assert.equal(own.status, 201);
    // The parent is all that the headers may give, to the span and to the job.
    assert.equal(own.span.spanContext().traceState, undefined);
    assert.equal(ledger.messages[0].data.includes("forged"), false);
    assert.equal(JSON.stringify(own.span.attributes).includes("forged"), false);
    assert.deepEqual(own.lookups, [[OWNER, PROJECT]]);
    assert.equal(own.span.spanContext().traceId, RUN_TRACE);
    assert.equal(own.span.parentSpanContext.spanId, RUN_SPAN);

    // A signed-in member who sends a trace that is not the one of the run.
    const forged = await render({
      ...(await signIn()),
      traceparent: FOREIGN_TRACE,
      tracestate: "vendor=forged",
    });
    assert.equal(forged.status, 201);
    isNewRoot(forged.span);
    assert.equal(forged.span.spanContext().traceState, undefined);
    // The context changes no outcome: both renders were admitted.
    assert.equal(ledger.jobs.size, 2);

    // Without a session or a CSRF token the right trace is refused as well, and nothing is read.
    const { "x-editagent-csrf": _csrf, ...withoutCsrf } = await signIn();
    for (const [headers, status] of [
      [{ traceparent }, 401],
      [{ authorization: "Bearer forged", traceparent }, 401],
      [{ ...withoutCsrf, traceparent }, 403],
    ]) {
      const refused = await render(headers);
      assert.equal(refused.status, status);
      assert.deepEqual(refused.lookups, []);
      isNewRoot(refused.span);
    }
    // Nor does any other route look at the header.
    const other = await render({ ...(await signIn()), traceparent }, `/projects/${PROJECT}/other`);
    assert.deepEqual(other.lookups, []);
    isNewRoot(other.span);
    assert.equal(ledger.jobs.size, 2);

    // The status poll that the worker sends next, and a request without a session.
    const [job] = ledger.jobs.keys();
    for (const [path, headers] of [
      [`/projects/${PROJECT}/exports/${job}`, await signIn()],
      ["/projects", {}],
    ]) {
      telemetry.reset();
      await (await fetch(origin + path, { headers: { ...headers, traceparent } })).text();
      const [poll] = telemetry.spans().filter((span) => span.kind === 1);
      isNewRoot(poll);
    }
  });

test("a match that comes too late leaves the API and the render job together in a new trace", async (t) => {
  const time = controlledTime(t);
  const lookup = deferred();
  const { render, ledger } = await serveRenders(t, () => {
    setImmediate(() => time.advance(LOOKUP_DEADLINE_MS));
    return lookup.promise;
  });
  const started = performance.now();
  const late = await render({
    ...(await signIn()),
    traceparent: `00-${RUN_TRACE}-${RUN_SPAN}-01`,
  });
  assert.equal(performance.now() - started, LOOKUP_DEADLINE_MS);
  assert.equal(late.status, 201);
  assert.equal(late.lookups.length, 1);
  isNewRoot(late.span);

  lookup.resolve([`00-${RUN_TRACE}-aaaaaaaaaaaaaaaa-01`]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await runNextJob(jobDeps(ledger), "render-remotion-v1", {}), "done");
  const spans = telemetry.spans();
  assertConnected(spans, late.span.name);
  isChild(named(spans, "enqueue render.remotion"), late.span);
  isChild(named(spans, "process render.remotion"), named(spans, "enqueue render.remotion"));
  assert.equal(ledger.jobs.size, 1);
});

test("a render without a waiting run, or with a failed lookup, is admitted in a new trace", async (t) => {
  for (const traces of [
    async () => [],
    async () => {
      throw new Error("database is gone");
    },
  ]) {
    const { render } = await serveRenders(t, traces);
    const result = await render({
      ...(await signIn()),
      traceparent: `00-${RUN_TRACE}-${RUN_SPAN}-01`,
    });
    assert.equal(result.status, 201);
    assert.equal(result.lookups.length, 1);
    isNewRoot(result.span);
  }
});

test("an upload is one connected trace through the media jobs to the Python analysis", async (t) => {
  const ASSET = mediaAssetId(id(20));
  const outbox = [];
  const ledger = memoryLedger((sql, values) => {
    if (sql.includes("INSERT INTO inspect_publication_outbox")) {
      outbox.push(insertedRow(sql, values));
      return [];
    }
    // The claim of the request itself finds nothing, as when the recovery loop has to publish.
    if (sql.startsWith("WITH due AS")) return values[3] === null ? outbox.splice(0) : [];
    if (sql.startsWith("UPDATE inspect_publication_outbox")) return [{}];
    const newest = [...ledger.jobs.values()].at(-1);
    // What the subquery over the jobs of the asset returns.
    if (sql.includes("FROM media_assets m JOIN projects p"))
      return [{ id: ASSET, project_id: PROJECT, trace_parent: newest.trace_parent }];
    if (sql.startsWith("UPDATE analysis_tasks SET publication_lease_until_ms"))
      return [{ job_id: newest.id }];
    return [];
  });
  const deps = jobDeps(ledger);
  const publication = new PostgresUploadPublication({
    pool: ledger.pool,
    jobs: deps.jobs,
    queue: ledger.queue,
    now: deps.now,
    newJobId: newId,
    newAttemptId: newId,
    queueName: "media",
  });
  const body = Buffer.from("video");
  const sha256 = createHash("sha256").update(body).digest("hex");
  const objects = new MemoryObjectStorage();
  await objects.put(mediaStorageKey(PROJECT, sha256), body, "video/mp4", sha256);
  const origin = await serve(t, {
    objects,
    mediaIds: { next: () => ASSET },
    publication,
  });
  const response = await fetch(`${origin}/projects/${PROJECT}/uploads/complete`, {
    method: "POST",
    headers: {
      ...(await signIn()),
      "content-type": "application/json",
      traceparent: FOREIGN_TRACE,
    },
    body: JSON.stringify({
      filename: "holiday.mp4",
      mimeType: "video/mp4",
      byteSize: body.length,
      sha256,
    }),
  });
  assert.equal(response.ok, true, await response.clone().text());
  assert.equal(ledger.jobs.size, 0);

  assert.equal(await publication.dispatchDue(), 1);
  assert.equal(await runNextJob(deps, "media", {}), "done");
  const analysis = new PostgresAnalysis(ledger.pool);
  await analysis.scheduleDerivations(ledger.queue, "media");
  assert.equal(await runNextJob(deps, "media", {}), "done");
  const derive = [...ledger.jobs.values()].at(-1);
  assert.equal(derive.job_type, "media.derive");
  ledger.jobs.set(id(40), analysisJob(id(40), ASSET, derive.trace_parent));
  await analysis.recover(ledger.queue);

  const { data } = ledger.messages.at(-1);
  const python = JSON.parse(
    execFileSync(
      "uv",
      [
        "run",
        "--frozen",
        "--project",
        resolve(root, "workers/ai-worker"),
        "python",
        resolve(root, "workers/ai-worker/tests/trace_bridge.py"),
      ],
      { input: data, encoding: "utf8", timeout: 120_000 },
    ),
  );
  assert.equal(python.result.status, "Completed");

  const spans = telemetry.spans();
  const request = named(spans, "POST /projects/:projectId/uploads/complete");
  assertConnected(spans, request.name);
  // The caller's trace id is not trusted on a public API.
  assert.equal(FOREIGN_TRACE.includes(request.spanContext().traceId), false);
  for (const type of ["media.inspect", "media.derive"])
    isChild(named(spans, `process ${type}`), named(spans, `enqueue ${type}`));
  const [remote] = python.resourceSpans[0].scopeSpans[0].spans;
  assert.equal(remote.name, "process analysis.transcript.v1");
  assert.equal(remote.traceId, request.spanContext().traceId);
  assert.equal(remote.parentSpanId, spanId(named(spans, "enqueue analysis.transcript.v1")));
});

function analysisJob(job, asset, traceParent) {
  return {
    id: job,
    queue_name: "media-analysis-v1-transcript",
    job_type: "analysis.transcript.v1",
    idempotency_key: `analysis.${job}`,
    status: "Queued",
    subject_kind: "media-asset",
    subject_id: asset,
    payload: { mediaAssetId: asset },
    timeout_ms: 1000,
    max_attempts: 2,
    attempt_count: 0,
    failure_reason: null,
    created_at: "1",
    updated_at: "1",
    trace_parent: traceParent,
  };
}
