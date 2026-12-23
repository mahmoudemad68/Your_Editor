import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JobEvent } from "@editagent/schemas";
import type { InspectionJob, JobEventStream, JobStatusApi } from "../job-contract";
import { MediaJobProgress } from "./job-progress";
import { InspectionJobState, JOB_SILENCE_MS } from "./inspection-job-state";
import { JOB_RECONNECT_BACKOFF_MS, ProjectJobEventStream } from "./job-event-stream";
const PROJECT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f",
  JOB = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
  NEXT = "018f6b6e-7c3a-7b2d-8d3e-9c0b1a2d3e4f";
const snapshot = (status: InspectionJob["status"] = "Queued", jobId = JOB): InspectionJob => ({
  jobId,
  jobType: "media.inspect",
  status,
  attempt: status === "Queued" ? 0 : 1,
  reason: status === "Failed" ? "processing_failed" : null,
  createdAt: jobId === JOB ? "100" : "200",
  updatedAt: "200",
  sequence: 0,
});
function state(
  sequence: number,
  status: InspectionJob["status"],
  attempt = 1,
  jobId = JOB,
): JobEvent {
  return {
    schemaVersion: 1,
    eventId: `${jobId}:${sequence}`,
    jobId,
    projectId: PROJECT,
    jobType: "media.inspect",
    sequence,
    attempt,
    occurredAt: new Date().toISOString(),
    kind: "state",
    status,
  };
}
function progress(
  sequence: number,
  percentage: number,
  stage: "proxy" | "staging" | "finalizing" = "proxy",
  attempt = 1,
  jobId = JOB,
): JobEvent {
  return {
    ...state(sequence, "Running", attempt, jobId),
    kind: "progress",
    percentage,
    stage,
  } as JobEvent;
}
class Stream implements JobEventStream {
  listener?: Parameters<JobEventStream["subscribe"]>[1];
  closed = 0;
  subscribe(_project: string, listener: Parameters<JobEventStream["subscribe"]>[1]) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
      this.closed++;
    };
  }
  async emit(event: JobEvent) {
    await act(async () => this.listener?.event(event));
  }
}
function fixture(status: InspectionJob["status"] = "Queued", canRetry = true) {
  const stream = new Stream();
  let current = snapshot(status),
    retries = 0,
    terminals = 0;
  const api: JobStatusApi = {
    snapshot: async () => current,
    retry: async () => {
      retries++;
      current = snapshot("Queued", NEXT);
      return current;
    },
  };
  const result = render(
    <MediaJobProgress
      projectId={PROJECT}
      mediaId="media"
      canRetry={canRetry}
      api={api}
      stream={stream}
      onTerminal={() => {
        terminals++;
      }}
    />,
  );
  return {
    stream,
    api,
    result,
    current: (job: InspectionJob) => {
      current = job;
    },
    retries: () => retries,
    terminals: () => terminals,
  };
}
afterEach(cleanup);
test("live stage/percentage and terminal DOM changes without reload, with explicit indeterminate start", async () => {
  const f = fixture();
  await screen.findByText("Waiting to start");
  await f.stream.emit(state(1, "Running"));
  assert.ok(screen.getByText("Processing…"));
  assert.equal(screen.getByRole("progressbar").hasAttribute("value"), false);
  for (const [seq, percent, stage, label] of [
    [2, 0, "staging", "Preparing"],
    [3, 25, "proxy", "Creating proxy"],
    [4, 75, "proxy", "Creating proxy"],
    [5, 100, "finalizing", "Finalizing"],
  ] as const) {
    await f.stream.emit(progress(seq, percent, stage));
    assert.ok(screen.getByText(`${label} · ${percent}%`));
  }
  await f.stream.emit(state(6, "Completed"));
  assert.ok(screen.getByText("Completed"));
  assert.equal(f.terminals(), 1);
  assert.equal(screen.queryByRole("progressbar"), null);
});
test("failed safe reason and real adapter retry switches Job identity; old Job cannot regress it", async () => {
  const f = fixture("Failed");
  await screen.findByText("Processing failed.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Waiting to start");
  assert.equal(f.retries(), 1);
  await f.stream.emit(progress(20, 99, "proxy", 1, JOB));
  assert.equal(screen.queryByText("Creating proxy · 99%"), null);
  await f.stream.emit(state(1, "Running", 1, NEXT));
  await f.stream.emit(progress(2, 25, "proxy", 1, NEXT));
  assert.ok(screen.getByText("Creating proxy · 25%"));
});
test("Viewer sees failure without actionable retry; retry errors retain terminal state", async () => {
  const f = fixture("Failed", false);
  await screen.findByText("Processing failed.");
  assert.equal(screen.queryByRole("button", { name: "Retry" }), null);
  f.result.unmount();
  const g = fixture("Cancelled");
  g.api.retry = async () => {
    throw new Error("unsafe internal text");
  };
  await screen.findByText("Processing was cancelled.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("alert");
  assert.ok(screen.getByText("Processing was cancelled."));
  assert.doesNotMatch(document.body.textContent!, /unsafe/);
});
test("duplicate/out-of-order ignored and cross-attempt 75 to 0 reset accepted", async () => {
  const f = fixture("Running");
  await screen.findByText("Processing…");
  await f.stream.emit(progress(5, 75));
  await f.stream.emit(progress(5, 25));
  await f.stream.emit(progress(4, 0));
  assert.ok(screen.getByText("Creating proxy · 75%"));
  await f.stream.emit(state(6, "Retrying"));
  assert.ok(screen.getByText("Retrying…"));
  await f.stream.emit(state(7, "Running", 2));
  await f.stream.emit(progress(8, 0, "staging", 2));
  assert.ok(screen.getByText("Preparing · 0%"));
});
test("reconnect reconciles authoritative successor and unmount releases stream/snapshot", async () => {
  const f = fixture();
  await screen.findByText("Waiting");
  f.current(snapshot("Completed", NEXT));
  await act(async () => f.stream.listener?.reconcile());
  await screen.findByText("Completed");
  f.result.unmount();
  assert.equal(f.stream.closed, 1);
});
test("Running reconciliation after a continuity gap discards stale percentages until a new report", async () => {
  const f = fixture("Running");
  await screen.findByText("Processing…");
  await f.stream.emit(progress(1, 75));
  assert.ok(screen.getByText("Creating proxy · 75%"));
  f.current({ ...snapshot("Running"), sequence: 2 });
  await act(async () => f.stream.listener?.reconcile());
  assert.ok(screen.getByText("Processing…"));
  assert.equal(screen.getByRole("progressbar").hasAttribute("value"), false);
  await f.stream.emit(progress(3, 80));
  assert.ok(screen.getByText("Creating proxy · 80%"));
});
test("snapshot race and pre-snapshot events do not overwrite newer SSE; retry race and cleanup", async () => {
  let resolve!: (job: InspectionJob | null) => void;
  const api: JobStatusApi = {
    snapshot: () =>
      new Promise((r) => {
        resolve = r;
      }),
    retry: async () => snapshot("Queued", NEXT),
  };
  const stream = new Stream();
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {});
  model.start();
  stream.listener!.event(state(2, "Running"));
  stream.listener!.event(progress(3, 75));
  resolve(snapshot());
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(model.getSnapshot().progress?.percentage, 75);
  const request = model.reconcile();
  stream.listener!.event(state(4, "Completed"));
  resolve(snapshot("Running"));
  await request;
  assert.equal(model.getSnapshot().job?.status, "Completed");
  model.stop();
  assert.equal(stream.closed, 1);
});
test("retry cannot be submitted twice while pending and stale snapshot is invalidated", async () => {
  let finish!: (job: InspectionJob) => void,
    calls = 0;
  const stream = new Stream();
  const api: JobStatusApi = {
    snapshot: async () => snapshot("Failed"),
    retry: () => {
      calls++;
      return new Promise((r) => {
        finish = r;
      });
    },
  };
  render(
    <MediaJobProgress
      projectId={PROJECT}
      mediaId="media"
      canRetry
      api={api}
      stream={stream}
      onTerminal={() => {}}
    />,
  );
  await screen.findByText("Processing failed.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  assert.equal(screen.getByRole("button").hasAttribute("disabled"), true);
  await act(async () => finish(snapshot("Queued", NEXT)));
  await screen.findByText("Waiting");
  assert.equal(calls, 1);
});

test("trusted retry winner with equal creation time overrides UUID ties; stale predecessor snapshot ignored", async () => {
  const stream = new Stream();
  let current = snapshot("Failed", NEXT);
  const predecessor = { ...current, createdAt: "200" };
  const successor = { ...snapshot("Queued", JOB), createdAt: "200" };
  current = predecessor;
  const api: JobStatusApi = { snapshot: async () => current, retry: async () => successor };
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {});
  model.start();
  await new Promise((r) => setTimeout(r, 0));
  await model.retry();
  assert.equal(model.getSnapshot().job?.jobId, JOB);
  await model.reconcile();
  assert.equal(model.getSnapshot().job?.jobId, JOB);
  model.stop();
});

test("a lost terminal event is recovered from the snapshot, without reload or reconnect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let current = snapshot(),
    reads = 0,
    terminals = 0;
  const stream = new Stream();
  const api: JobStatusApi = {
    snapshot: async () => {
      reads++;
      return current;
    },
    retry: async () => current,
  };
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {
    terminals++;
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  model.start();
  await settle();
  assert.equal(reads, 1);
  t.mock.timers.tick(JOB_SILENCE_MS - 1);
  stream.listener!.event(progress(1, 100, "finalizing"));
  // The publisher dropped the Completed event before it allocated a sequence number,
  // so no later event reveals a gap and the durable sequence equals the last one seen.
  current = { ...snapshot("Completed"), sequence: 1 };
  t.mock.timers.tick(JOB_SILENCE_MS - 1);
  await settle();
  assert.equal(reads, 1, "every event restarts the silence window");
  assert.equal(model.getSnapshot().job?.status, "Running");
  t.mock.timers.tick(1);
  await settle();
  assert.equal(model.getSnapshot().job?.status, "Completed");
  assert.equal(model.getSnapshot().progress, null);
  assert.equal(terminals, 1);
  t.mock.timers.tick(JOB_SILENCE_MS * 3);
  await settle();
  assert.equal(reads, 2, "a terminal Job is not read again");
  model.stop();
});
test("silent active Job keeps its progress, survives a failed read, and stops reading on unmount", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0,
    fail = false;
  const stream = new Stream();
  const api: JobStatusApi = {
    snapshot: async () => {
      reads++;
      if (fail) throw new Error("offline");
      return { ...snapshot("Running"), sequence: Math.min(reads, 2) };
    },
    retry: async () => snapshot(),
  };
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {});
  const silence = async () => {
    t.mock.timers.tick(JOB_SILENCE_MS);
    await new Promise((resolve) => setImmediate(resolve));
  };
  model.start();
  await new Promise((resolve) => setImmediate(resolve));
  stream.listener!.event(progress(2, 80));
  await silence();
  assert.equal(reads, 2);
  assert.equal(model.getSnapshot().progress?.percentage, 80);
  fail = true;
  await silence();
  assert.ok(model.getSnapshot().error);
  fail = false;
  await silence();
  assert.equal(reads, 4);
  assert.equal(model.getSnapshot().error, null);
  model.stop();
  await silence();
  assert.equal(reads, 4);
});

/** The real Project stream and panel state over a controllable transport and durable Job. */
function transportFixture() {
  let online = true,
    refusal = 503,
    controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const trace = { attempts: 0, opens: 0, reads: 0, readsSinceOpen: 0, terminals: 0 };
  const stream = new ProjectJobEventStream({
    getSnapshot: () => ({ status: "checking" }),
    subscribe: () => () => {},
    authenticatedFetch: async (_url, init) => {
      trace.attempts++;
      if (!online) return new Response(null, { status: refusal });
      trace.opens++;
      trace.readsSinceOpen = 0;
      const body = new ReadableStream<Uint8Array>({
        start(opened) {
          controller = opened;
          init?.signal?.addEventListener("abort", () => opened.error(new Error("aborted")));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const durable = { job: snapshot(), read: async () => durable.job };
  const api: JobStatusApi = {
    snapshot: async () => {
      trace.reads++;
      trace.readsSinceOpen++;
      return durable.read();
    },
    retry: async () => durable.job,
  };
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {
    trace.terminals++;
  });
  return {
    trace,
    durable,
    stream,
    model,
    status: () => model.getSnapshot().job?.status,
    break(status = 503) {
      online = false;
      refusal = status;
      controller?.close();
    },
    restore() {
      online = true;
    },
  };
}
const settled = async () => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
};
test("a transport outage outlasting the silence window reopens once and reconciles once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = transportFixture();
  // The page holds the Project stream open before the panel joins it.
  const release = f.stream.subscribe(PROJECT, { event() {}, reconcile() {} });
  await settled();
  f.model.start();
  await settled();
  assert.equal(f.status(), "Queued");
  assert.equal(f.trace.opens, 1);
  assert.equal(f.trace.reads, 1);

  f.break();
  await settled();
  f.durable.job = { ...snapshot("Completed"), sequence: 4 };
  // Refused attempts back off past the silence window: 250, 750, 1750 and 3750 ms.
  for (let elapsed = 0; elapsed < JOB_SILENCE_MS + 1000; elapsed += 250) {
    t.mock.timers.tick(250);
    await settled();
  }
  assert.equal(f.trace.attempts, 5);
  assert.equal(f.trace.reads, 1, "nothing is read while the stream is closed");
  assert.equal(f.status(), "Queued");

  f.restore();
  let recovery = 0;
  while (f.status() !== "Completed" && recovery < 6000) {
    t.mock.timers.tick(250);
    await settled();
    recovery += 250;
  }
  assert.equal(f.status(), "Completed");
  assert.ok(recovery <= JOB_RECONNECT_BACKOFF_MS.at(-1)!);
  assert.equal(f.trace.opens, 2);
  assert.equal(f.trace.readsSinceOpen, 1);
  assert.equal(f.trace.terminals, 1);
  t.mock.timers.tick(JOB_SILENCE_MS * 3);
  await settled();
  assert.equal(f.trace.opens, 2);
  assert.equal(f.trace.readsSinceOpen, 1);
  f.model.stop();
  release();
});
test("the silence re-read resumes after a reconnect and still recovers a lost terminal event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = transportFixture();
  f.model.start();
  await settled();
  f.break();
  await settled();
  f.restore();
  t.mock.timers.tick(JOB_RECONNECT_BACKOFF_MS[0]);
  await settled();
  assert.equal(f.trace.opens, 2);
  assert.equal(f.trace.readsSinceOpen, 1);
  assert.equal(f.status(), "Queued");
  // Completed while the stream is open, but its event never arrives.
  f.durable.job = { ...snapshot("Completed"), updatedAt: "300" };
  t.mock.timers.tick(JOB_SILENCE_MS);
  await settled();
  assert.equal(f.status(), "Completed");
  assert.equal(f.trace.opens, 2);
  assert.equal(f.trace.readsSinceOpen, 2);
  f.model.stop();
});
test("a slow reconciling read is not repeated or superseded by the silence window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = transportFixture();
  f.model.start();
  await settled();
  f.break();
  await settled();
  f.restore();
  let answer!: (job: InspectionJob) => void;
  f.durable.read = () => new Promise((resolve) => (answer = resolve));
  t.mock.timers.tick(JOB_RECONNECT_BACKOFF_MS[0]);
  await settled();
  assert.equal(f.trace.opens, 2);
  t.mock.timers.tick(JOB_SILENCE_MS * 2);
  await settled();
  assert.equal(f.trace.readsSinceOpen, 1);
  answer({ ...snapshot("Completed"), sequence: 4 });
  await settled();
  assert.equal(f.status(), "Completed");
  f.model.stop();
});
test("a stream refused for lost access ends the silence re-read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = transportFixture();
  f.model.start();
  await settled();
  const reads = f.trace.reads;
  f.break(404);
  await settled();
  t.mock.timers.tick(JOB_RECONNECT_BACKOFF_MS[0]);
  await settled();
  t.mock.timers.tick(JOB_SILENCE_MS * 4);
  await settled();
  assert.equal(f.trace.attempts, 2);
  assert.equal(f.trace.reads, reads);
  f.model.stop();
});
test("a retry during a pending read leaves the silence re-read working for the new Job", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0,
    current = snapshot("Failed"),
    hang = false;
  const stream = new Stream();
  const api: JobStatusApi = {
    snapshot: () => {
      reads++;
      return hang ? new Promise(() => {}) : Promise.resolve(current);
    },
    retry: async () => snapshot("Queued", NEXT),
  };
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {});
  model.start();
  await settled();
  hang = true;
  void model.reconcile();
  await model.retry();
  assert.equal(model.getSnapshot().job?.jobId, NEXT);
  hang = false;
  current = { ...snapshot("Completed", NEXT), updatedAt: "300" };
  t.mock.timers.tick(JOB_SILENCE_MS);
  await settled();
  assert.equal(reads, 3);
  assert.equal(model.getSnapshot().job?.status, "Completed");
  model.stop();
});
test("a read that never answers times out, and the next silence re-read recovers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timeouts: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", () => {
    timeouts.push(new AbortController());
    return timeouts.at(-1)!.signal;
  });
  let hang = false,
    current = snapshot("Running");
  const stream = new Stream();
  const api: JobStatusApi = {
    snapshot: (_project, _media, signal) =>
      hang
        ? new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(new Error("timed out"))),
          )
        : Promise.resolve(current),
    retry: async () => current,
  };
  const model = new InspectionJobState(PROJECT, "media", api, stream, () => {});
  model.start();
  await settled();
  hang = true;
  t.mock.timers.tick(JOB_SILENCE_MS);
  await settled();
  hang = false;
  current = { ...snapshot("Completed"), updatedAt: "300" };
  assert.equal(timeouts.length, 2);
  timeouts[1]!.abort();
  await settled();
  assert.equal(model.getSnapshot().job?.status, "Running");
  t.mock.timers.tick(JOB_SILENCE_MS);
  await settled();
  assert.equal(model.getSnapshot().job?.status, "Completed");
  model.stop();
});
