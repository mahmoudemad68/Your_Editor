import assert from "node:assert/strict";
import { test } from "node:test";
import { instant, projectId, type EnqueueJobCommand, type Job } from "@editagent/domain";
import { IdempotencyConflictError } from "./job-errors.js";
import {
  cancelJob,
  dropCancelled,
  publishStoredJob,
  storeCancellation,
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

test("the durable half of a cancellation asks nothing of the queue, and leaves other states alone", async () => {
  const { rows, deps } = world();
  await storeJob(deps, request());
  const queued = rows.get(id(1))!;
  const calls: string[] = [];
  const queue = {
    requestCancel: async (job: string) => void calls.push(`request ${job}`),
    discardQueued: async (job: string, name: string) => void calls.push(`discard ${job} ${name}`),
  } as unknown as RunJobDeps["queue"];
  const cancelled = await storeCancellation({ jobs: deps.jobs, now: deps.now }, id(1));
  assert.deepEqual([rows.get(id(1))?.status, calls], ["Cancelled", []]);
  await dropCancelled({ queue }, cancelled!);
  assert.deepEqual(calls, [`discard ${id(1)} ${queued.queueName}`]);
  // A worker has it, it has ended, or nobody knows it.
  assert.equal(await storeCancellation(deps, id(1)), null);
  rows.set(id(1), queued.start(instant(6n)));
  assert.equal(await storeCancellation(deps, id(1)), null);
  assert.equal(rows.get(id(1))?.status, "Running");
  assert.equal(await storeCancellation(deps, id(9)), null);

  rows.set(id(1), queued);
  calls.length = 0;
  await cancelJob({ ...deps, queue }, id(1));
  assert.equal(rows.get(id(1))?.status, "Cancelled");
  assert.deepEqual(calls, [`request ${id(1)}`, `discard ${id(1)} ${queued.queueName}`]);
});
