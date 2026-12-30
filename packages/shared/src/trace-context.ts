/**
 * W3C trace context at process boundaries: the job envelope, the database rows a
 * recovery loop publishes from, and internal HTTP calls.
 *
 * It is telemetry only. Nothing may read it to authorize, route or deduplicate work,
 * and a malformed value is dropped here instead of failing the work that carried it.
 */

import {
  context,
  createTraceState,
  isSpanContextValid,
  trace,
  type Context,
  type SpanContext,
} from "@opentelemetry/api";

export interface TraceContext {
  readonly traceparent: string;
  readonly tracestate?: string;
}

const TRACEPARENT = /^00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-([0-9a-f]{2})$/;
const TRACESTATE_MAX = 512;
const TRACESTATE_MEMBER =
  /^[a-z0-9][a-z0-9_\-*/@]{0,255}=[\x20-\x2b\x2d-\x3c\x3e-\x7e]{0,255}[\x21-\x2b\x2d-\x3c\x3e-\x7e]$/;

/** Returns a clean trace context, or undefined when the value is not one. */
export function acceptTraceContext(value: unknown): TraceContext | undefined {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const { traceparent, tracestate } = value as Record<string, unknown>;
  if (typeof traceparent !== "string" || !TRACEPARENT.test(traceparent)) {
    return undefined;
  }
  return validTraceState(tracestate) ? { traceparent, tracestate } : { traceparent };
}

/** The same check for a column or header that holds only the traceparent. */
export function acceptTraceParent(value: unknown): TraceContext | undefined {
  return acceptTraceContext({ traceparent: value });
}

function validTraceState(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= TRACESTATE_MAX &&
    value.split(",").every((member) => TRACESTATE_MEMBER.test(member))
  );
}

/** The active span as a trace context. Undefined when tracing is off. */
export function currentTraceContext(): TraceContext | undefined {
  const span = trace.getSpanContext(context.active());
  if (span === undefined || !isSpanContextValid(span)) {
    return undefined;
  }
  const flags = (span.traceFlags & 0xff).toString(16).padStart(2, "0");
  return acceptTraceContext({
    traceparent: `00-${span.traceId}-${span.spanId}-${flags}`,
    tracestate: span.traceState?.serialize(),
  });
}

/** Runs `run` as if the remote span were active. Without a usable value it only runs it. */
export function withTraceContext<T>(value: TraceContext | undefined, run: () => T): T {
  return value === undefined ? run() : context.with(remoteContext(value), run);
}

/** The active context with the remote span as the parent of the next span. */
export function remoteContext(value: TraceContext): Context {
  const parsed = TRACEPARENT.exec(value.traceparent);
  if (parsed === null) {
    return context.active();
  }
  const span: SpanContext = {
    traceId: parsed[1]!,
    spanId: parsed[2]!,
    traceFlags: Number.parseInt(parsed[3]!, 16),
    isRemote: true,
    ...(value.tracestate === undefined ? {} : { traceState: createTraceState(value.tracestate) }),
  };
  return trace.setSpanContext(context.active(), span);
}
