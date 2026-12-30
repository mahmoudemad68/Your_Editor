import assert from "node:assert/strict";
import { test } from "node:test";
import { instant, projectId, type EnqueueJobCommand, type Job } from "@editagent/domain";
import { IdempotencyConflictError } from "./job-errors.js";
import {
  cancelJob,
  publishStoredJob,
  storeJob,
  type JobRequest,
  type RunJobDeps,
} from "./run-job.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const request = (change: Partial<JobRequest> = {}): JobRequest => ({
  id: id(1),
  queueName: "renders",
  jobType: "render.remotion",
  idempotencyKey: "render:1",
  payload: { schemaVersion: 1 },
  subject: { kind: "project", projectId: projectId(id(2)) },
  timeoutMs: 1000,
  maxAttempts: 3,
  backoffBaseMs: 1000,
  ...change,
});
function world() {
  const rows = new Map<string, Job>(),
    sent: EnqueueJobCommand[] = [];
  const jobs = {
    findById: async (key: string) => rows.get(key) ?? null,
    findByIdempotencyKey: async (key: string) =>
      [...rows.values()].find((job) => job.idempotencyKey === key) ?? null,
    save: async (job: Job) => void rows.set(job.id, job),
  } as unknown as RunJobDeps["jobs"];
  const queue = {
    enqueue: async (command: EnqueueJobCommand) => {
      sent.push(command);
      return { jobId: command.id, duplicate: false };
    },
  } as unknown as RunJobDeps["queue"];
  return { rows, sent, deps: { jobs, queue, now: () => instant(5n) } };
}

test("a stored job reaches the queue only when it is published, and only while it waits", async () => {
  const { rows, sent, deps } = world();
  assert.deepEqual(await storeJob(deps, request()), { jobId: id(1), duplicate: false });
  assert.equal(rows.get(id(1))?.status, "Queued");
  assert.equal(sent.length, 0);

  await publishStoredJob(deps, id(1), 1000);
  assert.deepEqual(
    sent.map(({ id: job, payload, backoffBaseMs }) => ({ job, payload, backoffBaseMs })),
    [{ job: id(1), payload: { schemaVersion: 1 }, backoffBaseMs: 1000 }],
  );
  const queued = rows.get(id(1))!;
  for (const later of [queued.cancel(instant(6n)), queued.start(instant(6n))]) {
    rows.set(id(1), later);
    await publishStoredJob(deps, id(1), 1000);
  }
  await publishStoredJob(deps, id(9), 1000);
  assert.equal(sent.length, 1);
});

test("the same request finds its stored job, and other work under its key is refused", async () => {
  const { rows, deps } = world();
  await storeJob(deps, request());
  assert.deepEqual(await storeJob(deps, request({ id: id(3) })), { jobId: id(1), duplicate: true });
  await assert.rejects(
    storeJob(deps, request({ id: id(3), payload: { schemaVersion: 2 } })),
    IdempotencyConflictError,
  );
  assert.equal(rows.size, 1);
});

test("a cancellation whose caller stopped waiting writes nothing later, and a repeated one ends it", async () => {
  const { rows, deps } = world();
  await storeJob(deps, request());
  const discarded: string[] = [];
  let answer = () => {};
  const queue = {
    requestCancel: () => new Promise<void>((resolve) => (answer = resolve)),
    discardQueued: async (job: string) => void discarded.push(job),
  } as unknown as RunJobDeps["queue"];
  const stop = new AbortController();
  const late = cancelJob({ ...deps, queue }, id(1), stop.signal);
  stop.abort(new Error("no answer in time"));
  answer();
  await assert.rejects(late, /no answer in time/);
  assert.equal(rows.get(id(1))?.status, "Queued");

  const again = cancelJob({ ...deps, queue }, id(1), new AbortController().signal);
  answer();
  await again;
  assert.equal(rows.get(id(1))?.status, "Cancelled");
  assert.deepEqual(discarded, [id(1)]);
});
