/**
 * US-608: the time limits of the trace lookup of an agent render, on a controlled clock.
 *
 * The request tracing and the lookup are the real ones. The connection pool is a stand-in whose
 * answers the test holds back. render-trace.integration.test.mjs runs the same against PostgreSQL.
 */
/* global setImmediate */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import process from "node:process";
import { after, before, beforeEach, test } from "node:test";

import { PostgresRenderTraces } from "../../apps/api/dist/infrastructure/postgres-render-traces.js";
import { bindActor } from "../../apps/api/dist/presentation/actor.js";
import { traceRequests } from "../../apps/api/dist/presentation/request-telemetry.js";
import { enqueueJob, PostgresJobRepository } from "../../packages/job-queue/dist/index.js";
import { captureTelemetry } from "../../packages/shared/dist/telemetry-testing.js";
import { controlledTime, deferred, LOOKUP_DEADLINE_MS } from "./support/controlled-time.mjs";
import { memoryLedger } from "./support/memory-ledger.mjs";

const id = (n) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = id(1);
const PROJECT = id(2);
const RUN_TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const RUN_SPAN = "00f067aa0ba902b7";
const FOUND = { rows: [{ trace_parent: `00-${RUN_TRACE}-aaaaaaaaaaaaaaaa-01` }] };

let telemetry;
const unhandled = [];
const onUnhandled = (error) => unhandled.push(error);
before(() => {
  telemetry = captureTelemetry("test");
  process.on("unhandledRejection", onUnhandled);
});
after(async () => {
  process.off("unhandledRejection", onUnhandled);
  await telemetry.stop();
});
beforeEach(() => telemetry.reset());

/** Lets every promise that is already settled run its handlers, and reports late rejections. */
const settle = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

/** One API process. Each checkout and each statement waits until the test settles it. */
function api(t) {
  const time = controlledTime(t);
  const checkouts = [];
  const pool = {
    connect() {
      const checkout = { ...deferred(), statement: deferred(), statements: 0, released: [] };
      checkout.client = {
        query() {
          checkout.statements += 1;
          return checkout.statement.promise;
        },
        release: (destroy) => checkout.released.push(destroy ?? false),
      };
      checkout.connect = () => checkout.resolve(checkout.client);
      checkouts.push(checkout);
      return checkout.promise;
    },
  };
  const tracing = traceRequests(new PostgresRenderTraces(pool));
  const ledger = memoryLedger();
  let renders = 0;

  /** Sends the render request of an agent run through both tracing steps, up to its admission. */
  const render = () => {
    renders += 1;
    const number = renders;
    const request = {
      method: "POST",
      url: `/projects/${PROJECT}/timelines/${id(3)}/render`,
      headers: { traceparent: `00-${RUN_TRACE}-${RUN_SPAN}-01` },
    };
    const response = Object.assign(new EventEmitter(), {
      statusCode: 201,
      getHeader: () => "application/json",
    });
    const result = { admitted: 0, close: () => response.emit("close") };
    tracing.begin(request, response, () => {
      bindActor(request, OWNER);
      tracing.continueAgentRun(request, response, () => {
        result.admitted += 1;
        // What the route does: the job takes its trace from the active span.
        result.job = enqueueJob(
          {
            jobs: new PostgresJobRepository(ledger.pool),
            queue: ledger.queue,
            now: () => 1n,
            newAttemptId: () => id(900 + number),
          },
          {
            id: id(100 + number),
            queueName: "render-remotion-v1",
            jobType: "render.remotion",
            idempotencyKey: `render:${number}`,
            payload: { schemaVersion: 1 },
            subject: { kind: "project", projectId: PROJECT },
            timeoutMs: 1000,
            maxAttempts: 1,
            backoffBaseMs: 10,
          },
        );
      });
    });
    return result;
  };
  /** The trace that the API span and the queued job share, and the parent of the API span. */
  const traceOf = async (result) => {
    assert.equal(result.admitted, 1);
    await result.job;
    telemetry.reset();
    result.close();
    const [span] = telemetry.spans();
    const { trace_parent } = [...ledger.jobs.values()].at(-1);
    assert.equal(trace_parent.split("-")[1], span.spanContext().traceId);
    return { trace: span.spanContext().traceId, parent: span.parentSpanContext?.spanId };
  };
  const isNewRoot = async (result) => {
    const { trace, parent } = await traceOf(result);
    assert.equal(parent, undefined);
    assert.notEqual(trace, RUN_TRACE);
  };
  const isJoined = async (result) =>
    assert.deepEqual(await traceOf(result), { trace: RUN_TRACE, parent: RUN_SPAN });
  return { time, checkouts, render, isNewRoot, isJoined };
}

test("a match just inside the deadline is the parent of the request and of the queued render", async (t) => {
  const { time, checkouts, render, isJoined } = api(t);
  const request = render();
  time.advance(74);
  checkouts[0].connect();
  await settle();
  assert.equal(checkouts[0].statements, 1);
  time.advance(LOOKUP_DEADLINE_MS - 74 - 1);
  await settle();
  // Admission waits for the decision: the job must not start in the wrong trace.
  assert.equal(request.admitted, 0);
  checkouts[0].statement.resolve(FOUND);
  await settle();
  await isJoined(request);
  assert.equal(time.pending(), 0);
  assert.deepEqual(checkouts[0].released, [false]);
});

test("a checkout that never came in time costs 200 ms and runs no statement", async (t) => {
  const { time, checkouts, render, isNewRoot } = api(t);
  const request = render();
  time.advance(LOOKUP_DEADLINE_MS - 1);
  await settle();
  assert.equal(request.admitted, 0);
  time.advance(1);
  await settle();
  await isNewRoot(request);
  checkouts[0].connect();
  await settle();
  assert.equal(checkouts[0].statements, 0);
  assert.deepEqual(checkouts[0].released, [false]);
  assert.equal(request.admitted, 1);
});

test("a checkout past its own limit runs no statement either", async (t) => {
  const { time, checkouts, render, isNewRoot } = api(t);
  const request = render();
  time.advance(75);
  checkouts[0].connect();
  await settle();
  await isNewRoot(request);
  assert.equal(checkouts[0].statements, 0);
  assert.deepEqual(checkouts[0].released, [false]);
  assert.equal(time.pending(), 0);
});

for (const [title, finish, released] of [
  ["match", (statement) => statement.resolve(FOUND), [false]],
  ["failure", (statement) => statement.reject(new Error("canceling statement")), [true]],
])
  test(`a ${title} after the deadline changes nothing and gives its connection back once`, async (t) => {
    const { time, checkouts, render, isNewRoot } = api(t);
    const request = render();
    checkouts[0].connect();
    await settle();
    time.advance(LOOKUP_DEADLINE_MS);
    await settle();
    await isNewRoot(request);
    // The request did not wait for the cleanup.
    assert.deepEqual(checkouts[0].released, []);
    finish(checkouts[0].statement);
    await settle();
    assert.deepEqual(checkouts[0].released, released);
    assert.equal(request.admitted, 1);
    assert.deepEqual(unhandled, []);
  });

test("a match that wins against a late timer is still too late", async (t) => {
  const { time, checkouts, render, isNewRoot } = api(t);
  const request = render();
  checkouts[0].connect();
  await settle();
  time.block(LOOKUP_DEADLINE_MS);
  checkouts[0].statement.resolve(FOUND);
  await settle();
  await isNewRoot(request);
  assert.equal(time.pending(), 0);
});

test("a refused connection gives a new trace at once", async (t) => {
  const { time, checkouts, render, isNewRoot } = api(t);
  const request = render();
  checkouts[0].reject(new Error("too many clients"));
  await settle();
  await isNewRoot(request);
  assert.equal(time.pending(), 0);
  assert.deepEqual(unhandled, []);
});

test("a third lookup is skipped without a wait until a connection is back", async (t) => {
  const { time, checkouts, render, isNewRoot, isJoined } = api(t);
  const waiting = [render(), render()];
  for (const checkout of checkouts) checkout.connect();
  await settle();
  const skipped = render();
  await settle();
  await isNewRoot(skipped);
  assert.equal(checkouts.length, 2);

  // An expired lookup keeps its place while its statement is still running.
  time.advance(LOOKUP_DEADLINE_MS);
  await settle();
  assert.deepEqual(
    waiting.map((request) => request.admitted),
    [1, 1],
  );
  const alsoSkipped = render();
  await settle();
  await isNewRoot(alsoSkipped);
  assert.equal(checkouts.length, 2);

  checkouts[0].statement.reject(new Error("canceling statement"));
  await settle();
  const next = render();
  assert.equal(checkouts.length, 3);
  checkouts[2].connect();
  checkouts[2].statement.resolve(FOUND);
  await settle();
  await isJoined(next);
  checkouts[1].statement.resolve(FOUND);
  await settle();
  assert.deepEqual(unhandled, []);
});
