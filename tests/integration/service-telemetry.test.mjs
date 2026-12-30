/** What the job runner and the HTTP application record, and what they must never record. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Writable } from "node:stream";

import { InMemoryMediaAssetRepository } from "../../apps/api/dist/application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "../../apps/api/dist/application/in-memory-project-repository.js";
import { MemoryObjectStorage } from "../../apps/api/dist/application/memory-object-storage.js";
import { createApiApplication } from "../../apps/api/dist/create-api-application.js";
import { readQueueDepth } from "../../apps/api/dist/infrastructure/queue-depth.js";
import { bindActor } from "../../apps/api/dist/presentation/actor.js";
import {
  createUuidV7,
  instant,
  mediaAssetId,
  projectId,
  userId,
} from "../../packages/domain/dist/index.js";
import {
  cancelJob,
  enqueueJob,
  PostgresJobRepository,
  runNextJob,
} from "../../packages/job-queue/dist/index.js";
import { createServiceLogger, withTraceContext } from "../../packages/shared/dist/index.js";
import { captureTelemetry } from "../../packages/shared/dist/telemetry-testing.js";
import { memoryLedger } from "./support/memory-ledger.mjs";

const PROJECT = projectId("018f6b6e-7c3a-7000-8000-000000000010");
const OWNER = userId("018f6b6e-7c3a-7000-8000-000000000001");
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT = `00-${TRACE}-00f067aa0ba902b7-01`;
const SECRET = "SECRET /uploads/holiday.mp4";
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

const command = (jobType, changes = {}) => ({
  id: newId(),
  queueName: "queue",
  jobType,
  idempotencyKey: `${jobType}.${sequence}`,
  payload: { filename: SECRET },
  subject: { kind: "project", projectId: PROJECT },
  timeoutMs: 1000,
  maxAttempts: 2,
  backoffBaseMs: 10,
  ...changes,
});

const recorded = (spans) =>
  JSON.stringify(
    spans.map((span) => [span.name, span.attributes, span.events, span.status, span.links]),
  );
const traceOf = (span) => span.spanContext().traceId;

test("a malformed trace context costs the link and not the job", async () => {
  for (const traceContext of [
    { traceparent: "not-a-trace" },
    { traceparent: `00-${"0".repeat(32)}-00f067aa0ba902b7-01` },
    { traceparent: PARENT.repeat(50) },
    "text",
    null,
  ]) {
    telemetry.reset();
    const ledger = memoryLedger();
    const seen = [];
    const deps = jobDeps(ledger, async (envelope) => seen.push(envelope));
    await enqueueJob(deps, command("shape.malformed"));
    const [message] = ledger.messages;
    message.data = JSON.stringify({ ...JSON.parse(message.data), traceContext });
    assert.equal(await runNextJob(deps, "queue", {}), "done");
    assert.equal([...ledger.jobs.values()][0].status, "Completed");
    assert.equal("traceContext" in seen[0], false);
    const consumer = telemetry.spans().find((span) => span.name.startsWith("process "));
    assert.equal(consumer.parentSpanContext, undefined);
  }
});

test("a job published again keeps the trace of the request that created it", async () => {
  const ledger = memoryLedger();
  const deps = jobDeps(ledger);
  const work = command("shape.republished");
  await withTraceContext({ traceparent: PARENT }, () => enqueueJob(deps, work));
  // Redis lost the message; a later call without a trace publishes the row again.
  ledger.messages.length = 0;
  assert.equal((await enqueueJob(deps, { ...work, id: newId() })).duplicate, true);
  assert.equal(await runNextJob(deps, "queue", {}), "done");
  const spans = telemetry.spans();
  assert.equal(spans.length, 3);
  assert.deepEqual([...new Set(spans.map(traceOf))], [TRACE]);
});

test("each outcome of a job is counted, and a failure marks its span without the message", async () => {
  const ledger = memoryLedger();
  const fail = async () => {
    throw new RangeError(SECRET);
  };
  const type = "shape.failing";
  await enqueueJob(jobDeps(ledger), command(type, { maxAttempts: 1 }));
  await runNextJob(jobDeps(ledger, fail), "queue", {});
  const cancelled = command("shape.cancelled");
  await enqueueJob(jobDeps(ledger), cancelled);
  await cancelJob(jobDeps(ledger), cancelled.id);

  const text = await telemetry.metricsText();
  for (const line of [
    `editagent_job_transitions_total{job_type="${type}",state="started"} 1`,
    `editagent_job_transitions_total{job_type="${type}",state="failed"} 1`,
    `editagent_job_duration_seconds_count{job_type="${type}",outcome="failed"} 1`,
    `editagent_errors_total{source="job",job_type="${type}",error_type="RangeError"} 1`,
    `editagent_job_transitions_total{job_type="shape.cancelled",state="cancelled"} 1`,
  ])
    assert.ok(text.includes(`${line}\n`), `${line}\n${text}`);
  const consumer = telemetry.spans().find((span) => span.name === `process ${type}`);
  assert.equal(consumer.status.code, 2);
  assert.equal(consumer.attributes["job.outcome"], "failed");
  assert.ok(consumer.events.some((event) => event.name === "exception"));
  assert.equal(recorded(telemetry.spans()).includes("SECRET"), false);
  assert.equal(text.includes("SECRET"), false);
});

async function serve(t, composition = {}) {
  const app = await createApiApplication(
    {
      projects: new InMemoryProjectRepository(),
      clock: { now: () => instant(1n) },
      ids: { next: () => PROJECT },
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      mediaIds: { next: () => mediaAssetId(newId()) },
      presignTtlSeconds: 60,
      logger: createServiceLogger("api", new Writable({ write: (_c, _e, done) => done() })),
      ...composition,
    },
    (use) =>
      use((request, _response, next) => {
        bindActor(request, OWNER);
        next();
      }),
  );
  await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  return `http://127.0.0.1:${app.getHttpServer().address().port}`;
}

test("a request is recorded by its route pattern, without the URL", async (t) => {
  const origin = await serve(t);
  const headers = { traceparent: PARENT };
  await fetch(`${origin}/projects/${PROJECT}/media?token=${encodeURIComponent(SECRET)}`, {
    headers,
  });
  await fetch(`${origin}/SECRET/holiday.mp4`);
  await fetch(`${origin}/health`);
  const spans = telemetry.spans();
  assert.deepEqual(spans.map((span) => span.name).sort(), [
    "GET /projects/:projectId/media",
    "GET unmatched",
  ]);
  const text = await telemetry.metricsText();
  assert.match(
    text,
    /editagent_http_requests_total\{method="GET",route="\/projects\/:projectId\/media"/,
  );
  assert.match(text, /route="unmatched",status="404"\} 1\n/);
  for (const forbidden of ["SECRET", "holiday", PROJECT]) {
    assert.equal(recorded(spans).includes(forbidden), false, forbidden);
    assert.equal(text.includes(forbidden), false, forbidden);
  }
  // A public caller cannot choose the trace.
  assert.equal(
    spans.some((span) => traceOf(span) === TRACE),
    false,
  );
});

test("an inbound request id is echoed and logged, and never exported", async (t) => {
  const lines = [];
  const logger = createServiceLogger(
    "api",
    new Writable({
      write(chunk, _encoding, done) {
        lines.push(JSON.parse(chunk.toString()));
        done();
      },
    }),
  );
  const origin = await serve(t, { logger });
  const inbound = "SECRET-holiday.mp4";
  const response = await fetch(`${origin}/projects/${PROJECT}/media`, {
    headers: { "x-request-id": inbound },
  });
  assert.equal(response.headers.get("x-request-id"), inbound);
  const [span] = telemetry.spans();
  assert.equal(recorded([span]).includes("SECRET"), false);
  assert.equal((await telemetry.metricsText()).includes("SECRET"), false);
  assert.equal("correlation.id" in span.attributes, false);
  // The server's own id leads from the span to the log lines of the request.
  assert.match(span.attributes["request.id"], /^req_[0-9a-f]{32}$/);
  const received = lines.find((line) => line.requestId === span.attributes["request.id"]);
  assert.equal(received.correlationId, inbound);
});

test("the API does not serve its metrics", async (t) => {
  const origin = await serve(t);
  assert.equal((await fetch(`${origin}/metrics`)).status, 404);
});

test("an unexpected failure of a request is an error of the http source", async (t) => {
  const projects = new InMemoryProjectRepository();
  projects.findById = () => Promise.reject(new TypeError(SECRET));
  const origin = await serve(t, { projects });
  const response = await fetch(`${origin}/projects/${PROJECT}/media`);
  assert.equal(response.status, 500);
  const text = await telemetry.metricsText();
  assert.match(
    text,
    /editagent_errors_total\{source="http",job_type="",error_type="TypeError"\} 1\n/,
  );
  const [span] = telemetry.spans();
  assert.equal(span.status.code, 2);
  assert.equal(recorded([span]).includes("SECRET"), false);
});

test("queue depth is read from the ledger", async () => {
  const rows = [{ queue_name: "media", status: "Queued", jobs: 2, oldest_seconds: 7.5 }];
  assert.deepEqual(await readQueueDepth({ query: async () => ({ rows }) }), [
    { queue: "media", state: "Queued", jobs: 2, oldestSeconds: 7.5 },
  ]);
});
