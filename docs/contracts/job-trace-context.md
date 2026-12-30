# Trace context of jobs

US-608. How one trace follows a request through the queue to every worker job. How to run the dashboards is in [infra/observability](../../infra/observability/README.md).

## Envelope field

The job envelope ([schema](../../packages/schemas/src/job-envelope.schema.json), version 1) has one optional field. Envelopes without it stay valid.

```json
"traceContext": {
  "traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "tracestate": "vendor=value"
}
```

- The format is [W3C Trace Context](https://www.w3.org/TR/trace-context/), version `00`. `tracestate` is optional and at most 512 characters.
- A producer adds the field only while a trace is active. With tracing off, the envelope is the same as before US-608.
- A consumer checks the field before the schema and drops a malformed one. The job then runs in a trace of its own. Telemetry never sends a job to the dead-letter queue.
- **It is telemetry only.** Nothing may authorize, route, deduplicate or select work by it. Anyone who can write to the queue can set it.

**Rollout:** migration `0042_trace_context.sql` first, then every consumer, then `OTEL_EXPORTER_OTLP_ENDPOINT`, which turns on the producers of the field. A consumer built before US-608 rejects it, and a writer of `jobs` built since needs the column. Steps and rollback: [release](../release/README.md#deployment-smoke-and-failure).

## Spans

| Span                   | Kind     | Parent                                                             |
| ---------------------- | -------- | ------------------------------------------------------------------ |
| `POST /route/:pattern` | server   | None. The render of an agent run: the run, as described below      |
| `enqueue <job type>`   | producer | The request or job that created the work                           |
| `process <job type>`   | consumer | The `enqueue` span in the envelope, in TypeScript and Python alike |
| `model call`           | client   | The agent run                                                      |

Some loops publish work after its request has ended: agent runs, the upload outbox, derivations and analyses. They read the stored `trace_parent` of the row ([data model](../architecture/data-model.md)) and continue that trace. A derivation or analysis belongs to the trace of the newest inspection or derivation of its asset.

## Which `traceparent` the API accepts

The API gives every request a trace of its own and ignores the caller's `traceparent` and `tracestate`, because a public caller could otherwise attach requests to any trace.

There is one exception, and it needs no setting. The agent worker starts the render of a run through the public render route, with the session of the run's owner. The server span of `POST /projects/:projectId/timelines/:timelineId/render` continues the caller's `traceparent` when all of this holds:

1. Request authentication and the CSRF check have accepted the caller.
2. The database has a run of that caller, in that project, whose render is requested and not yet admitted.
3. The trace ID in the header is the one stored with that run (`agent_runs.trace_parent`).

So the trace always comes from the database. The header adds only which span of that trace is the parent. No API response names a trace (the `traceId` of a problem response is the correlation ID), and a caller who learned the ID of their own run could at most place their own render request in that run's trace. Anything else, including a failed lookup, gives the request a new trace. The check decides nothing but the parent of a span: authentication, admission and the response are the same with and without it.

`EDITAGENT_TRUST_TRACEPARENT=true` accepts the header of **every** caller, on every route. It is off by default, no part of EditAgent needs it, and it is only for an API that no public caller can reach directly. Compose publishes the API port, so leave it off there.

## What is recorded

- Spans hold identifiers that this system generated (job, run, subject, request), the job type, the attempt and the outcome. Metric labels hold only values from a small fixed set: job type, queue, state, outcome, route pattern, status and error type. A label keeps at most 200 values per process; further ones become `other`.
- Never the inbound `x-request-id`. The API still echoes and logs it as `correlationId`, but a caller can put any text in it. A server span has a `request.id` that the API generates instead. The log line `request.received` has both ids, as `requestId` and `correlationId`, so it leads from a span to the other lines of the request.
- Never file names, URLs, storage keys, payloads, prompts, transcripts or user data. An exception is recorded with its type and stack frames and without its message, because messages can quote input.

`tests/integration/connected-trace.test.mjs` proves the connected trace. `tests/integration/service-telemetry.test.mjs` proves the limits above.
