import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { SpanKind, SpanStatusCode } from "@opentelemetry/api";

import { captureTelemetry, type CapturedTelemetry } from "./telemetry-testing.js";
import {
  boundedLabel,
  errorType,
  observeQueues,
  openSpan,
  recordAgentRunUsage,
  recordError,
  recordHttpRequest,
  recordJobDuration,
  recordJobTransition,
  recordModelCall,
  recordRenderDuration,
  withSpan,
} from "./telemetry.js";
import { acceptTraceContext, currentTraceContext, withTraceContext } from "./trace-context.js";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT = `00-${TRACE}-00f067aa0ba902b7-01`;

let telemetry: CapturedTelemetry;

// Recorded before the SDK exists. The later assertions prove this no-op instrument is not kept.
recordJobTransition("media.inspect", "started");
before(() => {
  telemetry = captureTelemetry();
});
after(() => telemetry.stop());
beforeEach(() => telemetry.reset());

test("a trace context is accepted only when it is well formed", () => {
  assert.deepEqual(acceptTraceContext({ traceparent: PARENT }), { traceparent: PARENT });
  assert.deepEqual(acceptTraceContext({ traceparent: PARENT, tracestate: "a=1,b@c=x y" }), {
    traceparent: PARENT,
    tracestate: "a=1,b@c=x y",
  });
  for (const tracestate of ["", "no-equals", "a=1,", "a=\n", `a=${"x".repeat(600)}`, 7]) {
    assert.deepEqual(acceptTraceContext({ traceparent: PARENT, tracestate }), {
      traceparent: PARENT,
    });
  }
  for (const value of [
    undefined,
    null,
    PARENT,
    [],
    {},
    { traceparent: 1 },
    { traceparent: `${PARENT}0` },
    { traceparent: `${PARENT}\n` },
    { traceparent: PARENT.toUpperCase() },
    { traceparent: PARENT.replace(/^00/, "ff") },
    { traceparent: `00-${"0".repeat(32)}-00f067aa0ba902b7-01` },
    { traceparent: `00-${TRACE}-${"0".repeat(16)}-01` },
  ]) {
    assert.equal(acceptTraceContext(value), undefined);
  }
});

test("a span continues the remote trace and hands on its own context", async () => {
  assert.equal(currentTraceContext(), undefined);
  const inner = await withSpan(
    "outer",
    { kind: "consumer", parent: { traceparent: PARENT, tracestate: "a=1" } },
    () => withSpan("inner", { kind: "producer" }, async () => currentTraceContext()),
  );
  const [child, parent] = telemetry.spans();
  assert.equal(child?.name, "inner");
  assert.equal(child?.kind, SpanKind.PRODUCER);
  assert.equal(parent?.kind, SpanKind.CONSUMER);
  assert.equal(parent?.spanContext().traceId, TRACE);
  assert.equal(parent?.parentSpanContext?.spanId, "00f067aa0ba902b7");
  assert.equal(child?.parentSpanContext?.spanId, parent?.spanContext().spanId);
  assert.deepEqual(inner, {
    traceparent: `00-${TRACE}-${child?.spanContext().spanId}-01`,
    tracestate: "a=1",
  });
});

test("withTraceContext makes the stored parent active, and only runs without one", () => {
  assert.equal(
    withTraceContext({ traceparent: PARENT }, () => currentTraceContext()?.traceparent),
    PARENT,
  );
  assert.equal(
    withTraceContext(undefined, () => currentTraceContext()),
    undefined,
  );
});

test("an unsampled parent is continued without recording", async () => {
  const unsampled = PARENT.replace(/01$/, "00");
  const inside = await withSpan("quiet", { parent: { traceparent: unsampled } }, async () =>
    currentTraceContext(),
  );
  assert.match(inside?.traceparent ?? "", new RegExp(`^00-${TRACE}-[0-9a-f]{16}-00$`));
  assert.equal(telemetry.spans().length, 0);
});

test("a failure is an exception event with frames and without its message", async () => {
  const secret = "SECRET /uploads/holiday.mp4\n    at SECRET (SELECT secret)";
  await assert.rejects(
    withSpan("failing", {}, async () => {
      throw Object.assign(new TypeError(secret), { code: "ECONNREFUSED" });
    }),
    TypeError,
  );
  const [span] = telemetry.spans();
  assert.equal(span?.status.code, SpanStatusCode.ERROR);
  assert.equal(span?.attributes["error.type"], "ECONNREFUSED");
  const event = span?.events[0];
  assert.equal(event?.name, "exception");
  assert.equal(event?.attributes?.["exception.type"], "ECONNREFUSED");
  assert.match(String(event?.attributes?.["exception.stacktrace"]), /telemetry\.test\.js/);
  assert.equal(
    /SECRET|holiday/.test(
      JSON.stringify([span?.events, span?.attributes, span?.status, span?.name]),
    ),
    false,
  );
});

test("an open span reports what its owner sets", () => {
  const span = openSpan("GET", { kind: "server" });
  span.rename("GET /projects/:id");
  span.set({ "http.response.status_code": 200 });
  span.end();
  const [recorded] = telemetry.spans();
  assert.equal(recorded?.name, "GET /projects/:id");
  assert.equal(recorded?.attributes["http.response.status_code"], 200);
});

test("error types are codes or class names", () => {
  assert.equal(errorType(Object.assign(new Error("x"), { code: "23505" })), "23505");
  assert.equal(errorType(new RangeError("x")), "RangeError");
  assert.equal(errorType(Object.assign(new Error("x"), { code: "has space" })), "Error");
  assert.equal(errorType("a thrown string"), "Error");
});

test("a label keeps code-like values and a fixed number of them", () => {
  assert.equal(boundedLabel("shape", "media.inspect"), "media.inspect");
  assert.equal(boundedLabel("shape", "holiday video.mp4"), "other");
  assert.equal(boundedLabel("shape", "x".repeat(97)), "other");
  const kept = Array.from({ length: 300 }, (_, index) => boundedLabel("count", `value-${index}`));
  assert.equal(new Set(kept).size, 201);
  assert.equal(boundedLabel("count", "value-1"), "value-1");
});

test("a queue that empties is reported as zero", async () => {
  // A stale series would keep the stuck-queue alert firing.
  let samples = [{ queue: "emptied", state: "Queued", jobs: 1, oldestSeconds: 900 }];
  const stop = observeQueues(async () => samples);
  const labels = '{queue="emptied",state="Queued"}';
  assert.ok((await telemetry.metricsText()).includes(`_age_seconds${labels} 900\n`));
  samples = [];
  const text = await telemetry.metricsText();
  assert.ok(text.includes(`editagent_queue_jobs${labels} 0\n`));
  assert.ok(text.includes(`editagent_queue_oldest_job_age_seconds${labels} 0\n`));
  stop();
});

test("metrics are exposed with the names the dashboards use", async () => {
  recordJobTransition("media.inspect", "started");
  recordJobDuration("media.inspect", "finished", 3);
  recordError("job", new TypeError("SECRET"), "media.inspect");
  recordRenderDuration("ffmpeg", "completed", 12);
  recordHttpRequest({ method: "GET", route: "/projects/:projectId", status: 200, seconds: 0.02 });
  recordHttpRequest({ method: "GET", route: "/events", status: 200 });
  recordModelCall("completed", { inputTokens: 100, outputTokens: 20, estimatedCostMicros: 1500 });
  recordModelCall("failed");
  recordAgentRunUsage({ outcome: "Completed", tokens: 120, estimatedCostMicros: 1500 });
  const stop = observeQueues(async () => [
    { queue: "media", state: "Queued", jobs: 4, oldestSeconds: 61 },
  ]);
  const text = await telemetry.metricsText();
  stop();
  for (const line of [
    'editagent_job_transitions_total{job_type="media.inspect",state="started"} 1',
    'editagent_job_duration_seconds_count{job_type="media.inspect",outcome="finished"} 1',
    'editagent_job_duration_seconds_bucket{job_type="media.inspect",outcome="finished",le="5"} 1',
    'editagent_errors_total{source="job",job_type="media.inspect",error_type="TypeError"} 1',
    'editagent_render_duration_seconds_sum{strategy="ffmpeg",outcome="completed"} 12',
    'editagent_http_requests_total{method="GET",route="/events",status="200"} 1',
    'editagent_http_request_duration_seconds_count{method="GET",route="/projects/:projectId",status="200"} 1',
    'editagent_llm_calls_total{outcome="failed"} 1',
    'editagent_llm_tokens_total{direction="input"} 100',
    "editagent_llm_estimated_cost_usd_total 0.0015",
    'editagent_agent_run_tokens_sum{outcome="Completed"} 120',
    'editagent_agent_run_estimated_cost_usd_count{outcome="Completed"} 1',
    'editagent_queue_jobs{queue="media",state="Queued"} 4',
    'editagent_queue_oldest_job_age_seconds{queue="media",state="Queued"} 61',
  ]) {
    assert.ok(text.includes(`${line}\n`), line);
  }
  assert.equal(
    text.includes(
      'editagent_http_request_duration_seconds_count{method="GET",route="/events",status="200"}',
    ),
    false,
  );
  assert.equal(text.includes("SECRET"), false);
});
