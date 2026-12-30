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

The API gives every request a trace of its own and ignores the caller's `traceparent`, `tracestate` and `baggage`, because a public caller could otherwise attach requests to any trace.

There is one exception. No setting changes it or adds another. The agent worker starts the render of a run through the public render route, with the session of the run's owner. The server span of `POST /projects/:projectId/timelines/:timelineId/render` continues the caller's `traceparent` when all of this holds:

1. Request authentication and the CSRF check have accepted the caller.
2. The database has a run of that caller, in that project, whose render is requested and not yet admitted.
3. The trace ID in the header is the one stored with that run (`agent_runs.trace_parent`).

So the trace always comes from the database. The header adds only which span of that trace is the parent; `tracestate` and `baggage` are dropped here too. No API response names a trace (the `traceId` of a problem response is the correlation ID), and a caller who learned the ID of their own run could at most place their own render request in that run's trace. Anything else, including a failed or late lookup, gives the request a new trace. Status polls and every other route never look at the header. The check decides nothing but the parent of a span: authentication, admission and the response are the same with and without it.

A proxy in front of the API may strip `traceparent` from external requests, but it must pass on the header of the agent worker, or the render of a run gets a trace of its own.

### Limits of the lookup

The lookup in step 2 runs after authentication and CSRF and before the render is admitted, because the render job takes its trace from the server span. It may not use up the 4 seconds that the agent worker gives the whole request:

| Limit                                                   |             Value |
| ------------------------------------------------------- | ----------------: |
| Longest wait of the request, from before the connection |            200 ms |
| Getting a connection                                    |             75 ms |
| The statement, in PostgreSQL                            |            100 ms |
| The statement, in the API                               |            120 ms |
| Lookups at a time, each with a connection of its own    | 2 per API process |

- Past the 200 ms the request goes on in a new trace and does not wait for the lookup to clean up. The render job is then in that new trace as well. A result that comes later changes nothing.
- A third lookup does not queue. Its request gets a new trace at once.
- The connections belong to a pool that only this lookup uses, so it cannot take one from the requests. The pool opens them when they are needed, and never while tracing is off.
- The values are fixed in the code. The settings for the API's other database limits accept nothing tighter, so they do not change them.

## What is recorded

- Spans hold identifiers that this system generated (job, run, subject, request), the job type, the attempt and the outcome. Metric labels hold only values from a small fixed set: job type, queue, state, outcome, route pattern, status and error type. A label keeps at most 200 values per process; further ones become `other`.
- Never the inbound `x-request-id`. The API still echoes and logs it as `correlationId`, but a caller can put any text in it. A server span has a `request.id` that the API generates instead. The log line `request.received` has both ids, as `requestId` and `correlationId`, so it leads from a span to the other lines of the request.
- Never file names, URLs, storage keys, payloads, prompts, transcripts or user data. An exception is recorded with its type and stack frames and without its message, because messages can quote input.

`tests/integration/connected-trace.test.mjs` proves the connected trace. `tests/integration/service-telemetry.test.mjs` proves the limits above.
