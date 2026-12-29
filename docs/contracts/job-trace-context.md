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

**Rollout:** a consumer built before US-608 rejects the unknown field. Upgrade every worker before setting `OTEL_EXPORTER_OTLP_ENDPOINT` on any service.

## Spans

| Span                   | Kind     | Parent                                                             |
| ---------------------- | -------- | ------------------------------------------------------------------ |
| `POST /route/:pattern` | server   | None, or the caller when `EDITAGENT_TRUST_TRACEPARENT` is `true`   |
| `enqueue <job type>`   | producer | The request or job that created the work                           |
| `process <job type>`   | consumer | The `enqueue` span in the envelope, in TypeScript and Python alike |
| `model call`           | client   | The agent run                                                      |

Some loops publish work after its request has ended: agent runs, the upload outbox, derivations and analyses. They read the stored `trace_parent` of the row ([data model](../architecture/data-model.md)) and continue that trace. A derivation or analysis belongs to the trace of the newest inspection or derivation of its asset.

The API ignores a caller's `traceparent` by default, because a public caller could otherwise attach requests to any trace. The agent worker starts renders through the API, so those renders join the trace of their run only with `EDITAGENT_TRUST_TRACEPARENT=true`. Set it only where the reverse proxy removes `traceparent` from public requests.

## What is recorded

- Spans hold identifiers (job, run, subject, correlation), the job type, the attempt and the outcome. Metric labels hold only values from a small fixed set: job type, queue, state, outcome, route pattern, status and error type. A label keeps at most 200 values per process; further ones become `other`.
- Never file names, URLs, storage keys, payloads, prompts, transcripts or user data. An exception is recorded with its type and stack frames and without its message, because messages can quote input. The log line with the same `correlation.id` has the operational detail.

`tests/integration/connected-trace.test.mjs` proves the connected trace. `tests/integration/service-telemetry.test.mjs` proves the limits above.
