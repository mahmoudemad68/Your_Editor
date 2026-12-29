/**
 * Spans and metrics that application code may record. Only the OpenTelemetry API is
 * loaded here, so every call is a no-op until startTelemetry installs the SDK.
 *
 * Span attributes and metric labels carry ids, code-defined names and numbers. Error
 * messages stay out: they can quote SQL, paths, prompts or file names.
 */

import {
  context,
  metrics,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Counter,
  type Histogram,
  type ObservableGauge,
  type Span,
} from "@opentelemetry/api";

import { remoteContext, type TraceContext } from "./trace-context.js";

const SCOPE = "editagent";
const LABEL = /^[A-Za-z0-9/][A-Za-z0-9_.:/{}*-]{0,95}$/;
const LABEL_VALUES_MAX = 200;
const STACK_FRAMES_MAX = 20;
const STACK_LENGTH_MAX = 4096;

const JOB_SECONDS = [0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600];
const HTTP_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const RUN_TOKENS = [500, 1000, 2500, 5000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000];
const RUN_USD = [0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export type SpanAttributes = Readonly<Record<string, string | number | boolean>>;
export type SpanRole = "internal" | "server" | "client" | "producer" | "consumer";

export interface SpanOptions {
  readonly kind?: SpanRole;
  readonly attributes?: SpanAttributes;
  /** The remote parent. Without it the active span is the parent. */
  readonly parent?: TraceContext | undefined;
}

/** What application code may do to an open span. */
export interface ActiveSpan {
  set(attributes: SpanAttributes): void;
  rename(name: string): void;
  /** Marks the span as failed and records the exception on it. */
  fail(error: unknown): void;
}

export interface OpenSpan extends ActiveSpan {
  /** Runs `run` with this span active. */
  run<T>(run: () => T): T;
  end(): void;
}

const KINDS: Readonly<Record<SpanRole, SpanKind>> = {
  internal: SpanKind.INTERNAL,
  server: SpanKind.SERVER,
  client: SpanKind.CLIENT,
  producer: SpanKind.PRODUCER,
  consumer: SpanKind.CONSUMER,
};

/** Runs `run` inside a span. A thrown error is recorded on the span and rethrown. */
export async function withSpan<T>(
  name: string,
  options: SpanOptions,
  run: (span: ActiveSpan) => Promise<T>,
): Promise<T> {
  const span = openSpan(name, options);
  try {
    return await span.run(() => run(span));
  } catch (error) {
    span.fail(error);
    throw error;
  } finally {
    span.end();
  }
}

/** A span whose end is an event rather than a promise. The caller must end it. */
export function openSpan(name: string, options: SpanOptions = {}): OpenSpan {
  const parent = options.parent === undefined ? context.active() : remoteContext(options.parent);
  const span = trace.getTracer(SCOPE).startSpan(
    name,
    {
      kind: KINDS[options.kind ?? "internal"],
      ...(options.attributes === undefined ? {} : { attributes: { ...options.attributes } }),
    },
    parent,
  );
  const active = trace.setSpan(parent, span);
  return {
    set: (attributes) => void span.setAttributes({ ...attributes }),
    rename: (next) => void span.updateName(next),
    fail: (error) => failSpan(span, error),
    run: (run) => context.with(active, run),
    end: () => span.end(),
  };
}

function failSpan(span: Span, error: unknown): void {
  const type = errorType(error);
  const frames = stackFrames(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message: type });
  span.setAttribute("error.type", type);
  span.addEvent("exception", {
    "exception.type": type,
    ...(frames === undefined ? {} : { "exception.stacktrace": frames }),
  });
}

/** A short, code-defined name for an error: its code, otherwise its class. */
export function errorType(error: unknown): string {
  if (error === null || typeof error !== "object") {
    return "Error";
  }
  const { code, name } = error as { code?: unknown; name?: unknown };
  for (const value of [code, name]) {
    if (typeof value === "string" && /^[A-Za-z0-9_]{1,64}$/.test(value)) {
      return value;
    }
  }
  return "Error";
}

/** The call frames only. V8 puts the message first, and the message is not ours to publish. */
function stackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== "string") {
    return undefined;
  }
  const message = String(error.message);
  const at = error.stack.indexOf(message);
  if (at < 0) {
    return undefined;
  }
  const frames = error.stack
    .slice(at + message.length)
    .split("\n")
    .filter((line) => /^\s+at \S/.test(line))
    .slice(0, STACK_FRAMES_MAX)
    .join("\n");
  return frames.length === 0 ? undefined : frames.slice(0, STACK_LENGTH_MAX);
}

export type JobState = "started" | "finished" | "retrying" | "cancelled" | "failed";
export type JobOutcome = "finished" | "retrying" | "cancelled" | "failed" | "abandoned";

export interface QueueSample {
  readonly queue: string;
  readonly state: string;
  readonly jobs: number;
  /** Age of the oldest job in this state. */
  readonly oldestSeconds: number;
}

interface Instruments {
  readonly jobTransitions: Counter;
  readonly jobDuration: Histogram;
  readonly errors: Counter;
  readonly renderDuration: Histogram;
  readonly httpRequests: Counter;
  readonly httpDuration: Histogram;
  readonly modelCalls: Counter;
  readonly tokens: Counter;
  readonly cost: Counter;
  readonly runTokens: Histogram;
  readonly runCost: Histogram;
  readonly queueJobs: ObservableGauge;
  readonly queueOldest: ObservableGauge;
}

// The metrics API has no proxy provider: an instrument made before the SDK is installed
// stays a no-op for ever. Instruments are therefore kept per provider.
const instrumentsByProvider = new WeakMap<object, Instruments>();

function instruments(): Instruments {
  const provider = metrics.getMeterProvider();
  const known = instrumentsByProvider.get(provider);
  if (known !== undefined) {
    return known;
  }
  const meter = provider.getMeter(SCOPE);
  const histogram = (name: string, description: string, boundaries: number[]) =>
    meter.createHistogram(name, {
      description,
      advice: { explicitBucketBoundaries: boundaries },
    });
  const created: Instruments = {
    jobTransitions: meter.createCounter("editagent_job_transitions_total", {
      description: "Job state changes by job type.",
    }),
    jobDuration: histogram(
      "editagent_job_duration_seconds",
      "Time one worker spent on one job attempt.",
      JOB_SECONDS,
    ),
    errors: meter.createCounter("editagent_errors_total", {
      description: "Recorded exceptions by source, job type and error type.",
    }),
    renderDuration: histogram(
      "editagent_render_duration_seconds",
      "Wall time of one video render.",
      JOB_SECONDS,
    ),
    httpRequests: meter.createCounter("editagent_http_requests_total", {
      description: "HTTP requests by route pattern.",
    }),
    httpDuration: histogram(
      "editagent_http_request_duration_seconds",
      "HTTP request time, without event streams.",
      HTTP_SECONDS,
    ),
    modelCalls: meter.createCounter("editagent_llm_calls_total", {
      description: "Model calls by outcome.",
    }),
    tokens: meter.createCounter("editagent_llm_tokens_total", {
      description: "Model tokens by direction.",
    }),
    cost: meter.createCounter("editagent_llm_estimated_cost_usd_total", {
      description: "Model cost estimated from the price table, in US dollars.",
    }),
    runTokens: histogram(
      "editagent_agent_run_tokens",
      "Model tokens used by one agent run.",
      RUN_TOKENS,
    ),
    runCost: histogram(
      "editagent_agent_run_estimated_cost_usd",
      "Estimated model cost of one agent run, in US dollars.",
      RUN_USD,
    ),
    queueJobs: meter.createObservableGauge("editagent_queue_jobs", {
      description: "Unfinished jobs in the ledger by queue and state.",
    }),
    queueOldest: meter.createObservableGauge("editagent_queue_oldest_job_age_seconds", {
      description: "Age of the oldest unfinished job by queue and state.",
    }),
  };
  instrumentsByProvider.set(provider, created);
  return created;
}

const labelValues = new Map<string, Set<string>>();

/** Keeps a label to code-like values and a fixed number of them. */
export function boundedLabel(label: string, value: string): string {
  if (!LABEL.test(value)) {
    return "other";
  }
  const seen = labelValues.get(label) ?? new Set<string>();
  labelValues.set(label, seen);
  if (!seen.has(value)) {
    if (seen.size >= LABEL_VALUES_MAX) {
      return "other";
    }
    seen.add(value);
  }
  return value;
}

export function recordJobTransition(jobType: string, state: JobState): void {
  instruments().jobTransitions.add(1, { job_type: boundedLabel("job_type", jobType), state });
}

export function recordJobDuration(jobType: string, outcome: JobOutcome, seconds: number): void {
  instruments().jobDuration.record(seconds, {
    job_type: boundedLabel("job_type", jobType),
    outcome,
  });
}

/**
 * Counts an exception and records it on the active span, if there is one. `source` names the
 * place in the code; `jobType` is empty outside jobs.
 */
export function recordError(source: string, error: unknown, jobType = ""): void {
  const span = trace.getActiveSpan();
  if (span !== undefined) {
    failSpan(span, error);
  }
  countError(source, error, jobType);
}

/** Counts an exception that the active span did not raise. */
export function countError(source: string, error: unknown, jobType = ""): void {
  instruments().errors.add(1, {
    source: boundedLabel("source", source),
    job_type: jobType === "" ? "" : boundedLabel("job_type", jobType),
    error_type: boundedLabel("error_type", errorType(error)),
  });
}

export function recordRenderDuration(
  strategy: string,
  outcome: "completed" | "cancelled" | "failed",
  seconds: number,
): void {
  instruments().renderDuration.record(seconds, {
    strategy: boundedLabel("strategy", strategy),
    outcome,
  });
}

export function recordHttpRequest(request: {
  readonly method: string;
  readonly route: string;
  readonly status: number;
  /** Leave it out for an event stream, whose length says nothing about latency. */
  readonly seconds?: number;
}): void {
  const labels: Attributes = {
    method: boundedLabel("method", request.method),
    route: boundedLabel("route", request.route),
    status: String(request.status),
  };
  instruments().httpRequests.add(1, labels);
  if (request.seconds !== undefined) {
    instruments().httpDuration.record(request.seconds, labels);
  }
}

export function recordModelCall(
  outcome: "completed" | "failed",
  usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly estimatedCostMicros: number;
  },
): void {
  const { modelCalls, tokens, cost } = instruments();
  modelCalls.add(1, { outcome });
  if (usage !== undefined) {
    tokens.add(usage.inputTokens, { direction: "input" });
    tokens.add(usage.outputTokens, { direction: "output" });
    cost.add(usage.estimatedCostMicros / 1_000_000);
  }
}

/** One finished agent run. The run id belongs on the span, never on a label. */
export function recordAgentRunUsage(usage: {
  readonly outcome: string;
  readonly tokens: number;
  readonly estimatedCostMicros: number;
}): void {
  const labels = { outcome: boundedLabel("outcome", usage.outcome) };
  instruments().runTokens.record(usage.tokens, labels);
  instruments().runCost.record(usage.estimatedCostMicros / 1_000_000, labels);
}

/**
 * Reads the queues on every scrape. Returns a function that stops it. The SDK repeats the last
 * value of a series that is not observed again, so a queue that emptied is reported as zero.
 */
export function observeQueues(read: () => Promise<readonly QueueSample[]>): () => void {
  const { queueJobs, queueOldest } = instruments();
  const meter = metrics.getMeterProvider().getMeter(SCOPE);
  const reported = new Map<string, { queue: string; state: string }>();
  const observe: Parameters<typeof meter.addBatchObservableCallback>[0] = async (result) => {
    let samples: readonly QueueSample[];
    try {
      samples = await read();
    } catch (error) {
      countError("queue.depth", error);
      return;
    }
    const emptied = new Map(reported);
    for (const sample of samples) {
      const labels = { queue: boundedLabel("queue", sample.queue), state: sample.state };
      const key = `${labels.queue} ${labels.state}`;
      reported.set(key, labels);
      emptied.delete(key);
      result.observe(queueJobs, sample.jobs, labels);
      result.observe(queueOldest, sample.oldestSeconds, labels);
    }
    for (const labels of emptied.values()) {
      result.observe(queueJobs, 0, labels);
      result.observe(queueOldest, 0, labels);
    }
  };
  meter.addBatchObservableCallback(observe, [queueJobs, queueOldest]);
  return () => meter.removeBatchObservableCallback(observe, [queueJobs, queueOldest]);
}
