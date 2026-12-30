import assert from "node:assert/strict";
import { test } from "node:test";
import type { EnqueueJobCommand, JobEnvelope, JobQueue } from "@editagent/domain";
import type { Pool } from "pg";
import { world, project, run as renderingRun, id } from "./fixtures/loop-world.test.js";
import { AGENT_RUN_CONCURRENCY, checkedRunConcurrency } from "./contracts.js";
import { ABANDONED_RENDERS, PostgresAgentRuns, type AbandonedRender } from "./postgres.js";
import { consumeAgentRuns, consumeControlledAgentRuns } from "./runtime.js";

interface Admitted {
  deadline: number;
  state: string;
  stopReason: string | null;
  after?: string;
}
/** The consumer and the job lifecycle are the real ones. PostgreSQL and BullMQ are in memory, so
 * the SQL of the ledger is covered by apps/api/src/agent-runs.integration.test.ts only. */
function ledger(max = 10) {
  const admitted = new Map<string, Admitted>(),
    jobs = new Map<string, Record<string, unknown>>(),
    known = new Set<string>(),
    waiting: JobEnvelope[] = [];
  const open = (key: string) => admitted.get(key)?.state === "Pending";
  const finish = (key: string, state: string, stopReason: string | null = null) =>
    Object.assign(admitted.get(key)!, { state, stopReason });
  const query = async (sql: string, values: readonly unknown[] = []) => {
    const rows: unknown[] = [];
    if (sql.includes("FROM agent_runs")) {
      if (open(String(values[0]))) rows.push({ project_id: project, correlation_id: id(99) });
    } else if (sql.startsWith("INSERT INTO jobs")) {
      const columns =
        "id queue_name job_type idempotency_key status subject_kind subject_id payload timeout_ms max_attempts attempt_count failure_reason created_at updated_at";
      const row = Object.fromEntries(columns.split(" ").map((name, i) => [name, values[i]]));
      jobs.set(String(row.id), { ...row, payload: JSON.parse(String(row.payload)) });
      return { rows, rowCount: 1 };
    } else if (sql.includes("WHERE idempotency_key = $1"))
      rows.push(...[...jobs.values()].filter((j) => j.idempotency_key === values[0]));
    else if (sql.includes("WHERE id = $1") && jobs.has(String(values[0])))
      rows.push(jobs.get(String(values[0])));
    return { rows, rowCount: rows.length };
  };
  const pool = { options: { max }, query, connect: async () => ({ query, release() {} }) };
  const pendingIds = async () => [...admitted.keys()].filter(open);
  const runs = {
    pool,
    loopProfile: () => null,
    unheldIds: async () =>
      (await pendingIds()).filter((key) => jobs.get(key)?.status !== "Running"),
    deliverableIds: async () =>
      (await pendingIds()).filter((key) => {
        const { after } = admitted.get(key)!;
        return !after || !open(after);
      }),
    settleUndeliverable: async (key: string) => {
      // A worker may have taken the run since it was listed.
      if (jobs.get(key)?.status !== "Running" && admitted.get(key)!.deadline <= Date.now())
        finish(key, "Failed", "DEADLINE_EXCEEDED");
    },
  } as unknown as PostgresAgentRuns;
  const queue = {
    async enqueue(command: EnqueueJobCommand) {
      if (known.has(command.id)) return { jobId: command.id, duplicate: true };
      known.add(command.id);
      waiting.push({
        ...command,
        schemaVersion: 1,
        jobId: command.id,
        attempt: 1,
        subject: { kind: "project", id: project },
      });
      return { jobId: command.id, duplicate: false };
    },
    async reserve(queueName: string) {
      const envelope = waiting.shift();
      return envelope
        ? { envelope, receipt: { jobId: envelope.jobId, queueName, token: envelope.jobId } }
        : null;
    },
    complete: async () => undefined,
    fail: async () => undefined,
    release: async () => undefined,
    isCancelRequested: async () => false,
    whenLockLost: () => undefined,
    ownsReservation: async () => true,
  } as unknown as JobQueue;
  const admit = (key: string, deadlineMs = 60_000, after?: string) =>
    admitted.set(key, {
      deadline: Date.now() + deadlineMs,
      state: "Pending",
      stopReason: null,
      ...(after ? { after } : {}),
    });
  return { admitted, runs, queue, admit, open, finish, published: () => known };
}
const abandoned = (count: number): AbandonedRender[] =>
  Array.from({ length: count }, (_, n) => ({
    runId: id(200 + n),
    projectId: project,
    generation: 1,
    jobId: id(400 + n),
    createdAt: String(n),
  }));
async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < end, "bounded condition did not arrive");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a connection that could not roll back never returns to the pool", async () => {
  for (const [answers, broken] of [
    [true, false],
    [false, true],
  ]) {
    const released: unknown[] = [];
    const client = {
      async query(sql: string) {
        if (sql === "BEGIN" || (sql === "ROLLBACK" && answers)) return { rows: [], rowCount: 0 };
        throw new Error(sql === "ROLLBACK" ? "no answer to the rollback" : "the statement failed");
      },
      release: (destroy: unknown) => released.push(destroy),
    };
    const runs = new PostgresAgentRuns({ connect: async () => client } as unknown as Pool);
    // The caller sees why the work failed, and not that the rollback failed too.
    await assert.rejects(runs.get(id(1), project, id(2)), /the statement failed/);
    assert.deepEqual(released, [broken]);
  }
});

test("a run that waits for a long render does not make a queued run miss its deadline", async () => {
  const l = ledger(),
    queued = id(60),
    stop = new AbortController();
  let errors = 0;
  // The render is ready only after the queued run has ended. A worker that is held by the wait
  // uses up the render budget, and by then the deadline of the queued run has passed.
  const rendering = world({
    get renderPolls() {
      return l.open(queued) ? Infinity : 0;
    },
    renderBudgetMs: 5000,
    duringRender: () => void l.admit(queued, 2500),
  });
  l.admit(renderingRun);
  const consuming = consumeControlledAgentRuns(
    l.runs,
    l.queue,
    stop.signal,
    () => errors++,
    async (_runs, key) => {
      if (key === renderingRun) {
        await rendering.start();
        l.finish(key, rendering.outcome().state, rendering.outcome().planningStop);
      } else if (l.admitted.get(key)!.deadline > Date.now()) l.finish(key, "Completed");
    },
  );
  try {
    await until(() => l.admitted.has(queued) && !l.open(queued) && !l.open(renderingRun), 20_000);
  } finally {
    stop.abort();
    await consuming;
  }
  assert.deepEqual(
    [renderingRun, queued].map((key) => [
      l.admitted.get(key)!.state,
      l.admitted.get(key)!.stopReason,
    ]),
    [
      ["Completed", null],
      ["Completed", null],
    ],
  );
  assert.equal(errors, 0);
});

test("the worker handles a bounded number of runs at the same time", async (t) => {
  assert.equal(AGENT_RUN_CONCURRENCY, 4);
  for (const [concurrency, expected] of [
    [undefined, 4],
    [1, 1],
  ] as const)
    await t.test(`${concurrency ?? "default"}: ${expected} at a time`, async () => {
      const l = ledger(),
        stop = new AbortController(),
        keys = [1, 2, 3, 4, 5, 6].map((n) => id(60 + n)),
        started: string[] = [];
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      keys.forEach((key) => l.admit(key));
      const consuming = consumeControlledAgentRuns(
        l.runs,
        l.queue,
        stop.signal,
        () => assert.fail("consumer error"),
        async (_runs, key) => {
          started.push(key);
          await held;
          l.finish(key, "Completed");
        },
        concurrency,
      );
      try {
        await until(() => started.length === expected);
        // Longer than the interval between two attempts to take a run.
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.deepEqual(started, keys.slice(0, expected));
        release();
        await until(() => !keys.some(l.open));
      } finally {
        release();
        stop.abort();
        await consuming;
      }
      assert.deepEqual(started, keys);
    });
});

test("a run on the timeline of an unfinished run is not delivered, and takes no place", async () => {
  const l = ledger(),
    [first, second, expired, other] = [71, 72, 73, 74].map(id) as [string, string, string, string],
    stop = new AbortController(),
    started: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  l.admit(first);
  l.admit(second, 60_000, first);
  l.admit(expired, 300, first);
  l.admit(other);
  const consuming = consumeControlledAgentRuns(
    l.runs,
    l.queue,
    stop.signal,
    () => assert.fail("consumer error"),
    async (_runs, key) => {
      started.push(key);
      if (key === first) await held;
      l.finish(key, "Completed");
    },
    2,
  );
  try {
    await until(() => !l.open(other) && !l.open(expired));
    assert.deepEqual([...l.published()], [first, other]);
    // It never started, and its own deadline still ends it.
    assert.equal(l.admitted.get(expired)!.stopReason, "DEADLINE_EXCEEDED");
    release();
    await until(() => !l.open(second));
  } finally {
    release();
    stop.abort();
    await consuming;
  }
  assert.deepEqual(started, [first, other, second]);
});

test("a render cancellation that does not end holds up no expired run and no new one", async () => {
  const l = ledger(11),
    [expired, waiting] = [81, 82].map(id) as [string, string],
    stop = new AbortController();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve)),
    cancelled: string[] = [];
  l.runs.abandonedRenders = async () => abandoned(1);
  const consuming = consumeControlledAgentRuns(
    l.runs,
    l.queue,
    stop.signal,
    () => assert.fail("consumer error"),
    async (_runs, key) => void l.finish(key, "Completed"),
    undefined,
    {
      cancel: async (run) => {
        cancelled.push(run);
        await held;
      },
    },
  );
  try {
    await until(() => cancelled.length === 1);
    l.admit(waiting);
    // It waits for the first one, so only the publisher can end it.
    l.admit(expired, 0, waiting);
    await until(() => !l.open(waiting) && !l.open(expired), 2000);
    assert.equal(cancelled.length, 1);
  } finally {
    release();
    stop.abort();
    await consuming;
  }
});

test("a render that cannot be cancelled does not keep the cleanup from the ones behind it", async () => {
  const l = ledger(11),
    all = abandoned(ABANDONED_RENDERS + 2),
    open = new Set(all.map(({ runId }) => runId)),
    stuck = all[0]!.runId,
    stop = new AbortController(),
    after: (string | undefined)[] = [];
  let failures = 0,
    errors = 0;
  l.runs.abandonedRenders = async (last) => {
    after.push(last?.jobId);
    return all
      .filter(({ runId, jobId }) => open.has(runId) && (!last || jobId > last.jobId))
      .slice(0, ABANDONED_RENDERS);
  };
  const consuming = consumeAgentRuns(l.runs, l.queue, stop.signal, () => errors++, {
    async cancel(run) {
      if (run === stuck && ++failures < 3) throw new Error("no answer");
      open.delete(run);
    },
  });
  try {
    await until(() => failures === 2);
    assert.deepEqual([...open], [stuck]);
    // It has its turn again when the list is at its end, and then succeeds.
    await until(() => open.size === 0);
  } finally {
    stop.abort();
    await consuming;
  }
  assert.equal(errors, 2);
  assert.deepEqual(after.slice(0, 2), [undefined, all[0]!.jobId]);
});

test("a concurrency that the connection pool cannot serve is refused", async () => {
  assert.deepEqual([checkedRunConcurrency(4, 10), checkedRunConcurrency(1, 4)], [4, 1]);
  for (const [runs, pool] of [
    [0, 10],
    [1.5, 10],
    [Number.NaN, 10],
    [5, 10],
    [1, 3],
  ] as const)
    assert.throws(() => checkedRunConcurrency(runs, pool), { code: "invalid_input" });
  // The cleanup of abandoned renders holds one more.
  assert.equal(checkedRunConcurrency(4, 11, true), 4);
  assert.throws(() => checkedRunConcurrency(4, 10, true), { code: "invalid_input" });
  const l = ledger(6);
  await assert.rejects(
    consumeControlledAgentRuns(
      l.runs,
      l.queue,
      new AbortController().signal,
      () => undefined,
      async () => undefined,
    ),
    { code: "invalid_input" },
  );
});
