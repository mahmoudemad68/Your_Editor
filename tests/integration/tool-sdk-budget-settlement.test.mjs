/** Issue 51: reservations are released only on durable evidence, once, with their history kept. */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { Job, createUuidV7, instant, jobId, projectId } from "../../packages/domain/dist/index.js";
import {
  PostgresRemoteCallStore,
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  QueueToolDispatcher,
  RemoteToolConsumer,
  RemoteToolSupervisor,
  ToolError,
  ToolExecutor,
  ToolRegistry,
  contentHash,
} from "../../packages/tool-sdk/dist/index.js";
import { UNREVIEWED_TEST_TOOLS } from "../../packages/tool-sdk/dist/unreviewed-tools.js";
import {
  BullMqJobQueue,
  JobCancelledError,
  PermanentJobError,
  PostgresJobRepository,
  RedisJobEventPublisher,
  cancelJob,
  enqueueJob,
  runNextJob,
} from "../../packages/job-queue/dist/index.js";
import { startPostgres, startRedis } from "./support/containers.mjs";

const { AbortController } = globalThis;
const root = path.resolve(import.meta.dirname, "../..");
const migrationRoot = path.join(root, "apps/api/migrations");
const RESERVED = 1000;
const CHARGE = 100;
const newId = () => createUuidV7(Date.now(), randomBytes(10));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, label) => {
  const end = performance.now() + 15000;
  while (performance.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(10);
  }
  assert.fail(`Not reached: ${label}`);
};
const opened = {
  sequence: 1,
  kind: "reserved",
  previous: 0,
  cost: RESERVED,
  cost_basis: "reserved",
  evidence: "admission",
};
const settled = (cost, cost_basis, evidence) => ({
  sequence: 2,
  kind: "settled",
  previous: RESERVED,
  cost,
  cost_basis,
  evidence,
});

/** Counts for this file alone. The spec reporter totals the whole `pnpm test` run, so these are
 * printed separately, and also when a suite aborts: a case that never finished is a skip. */
const tally = { tests: 0, pass: 0, fail: 0 };
const counted = (run) => {
  tally.tests++;
  return async (...args) => {
    try {
      await run(...args);
      tally.pass++;
    } catch (error) {
      tally.fail++;
      throw error;
    }
  };
};
const outcomeOf = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );

let pg, redis;
before(
  async () => {
    try {
      pg = await startPostgres();
      redis = await startRedis();
    } catch (e) {
      await Promise.allSettled([pg?.close(), redis?.close()]);
      throw e;
    }
  },
  { timeout: 300000 },
);
after(async () => {
  const { tests, pass, fail } = tally;
  console.info(
    `BUDGET_SETTLEMENT_COUNTS tests=${tests} pass=${pass} fail=${fail} skip=${tests - pass - fail}`,
  );
  const result = await Promise.allSettled([pg?.close(), redis?.close()]);
  assert.ok(
    result.every((r) => r.status === "fulfilled"),
    "Service cleanup",
  );
});

async function migrate(pool, include) {
  const files = (await readdir(migrationRoot)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files.filter(include))
    await pool.query(await readFile(path.join(migrationRoot, file), "utf8"));
}

test(
  "Issue 51 evidence-based budget settlement on real PostgreSQL, Redis and BullMQ",
  { timeout: 480000 },
  counted(async (t) => {
    // Declared first and run below, so the printed total includes cases that were never reached.
    const cases = [];
    const check = (name, run) => cases.push([name, counted(run)]);
    const namespace = `settlement_${randomUUID().replaceAll("-", "")}`;
    const bootstrap = new Pool({ connectionString: pg.url });
    await bootstrap.query(`CREATE SCHEMA ${namespace}`);
    const pool = new Pool({
      connectionString: pg.url,
      options: `-c search_path=${namespace}`,
      connectionTimeoutMillis: 2000,
      statement_timeout: 5000,
      max: 12,
    });
    const events = new RedisJobEventPublisher(pool, redis.url);
    const queue = new BullMqJobQueue(redis.url, {
      events,
      lockDurationMs: 2000,
      stalledIntervalMs: 200,
    });
    const children = new Set();
    try {
      await migrate(pool, () => true);
      const owner = newId();
      await pool.query(
        "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES ($1,'settlement@example.com','$argon2id$test',0,0)",
        [owner],
      );
      const schema = {
        type: "object",
        additionalProperties: false,
        required: ["text"],
        properties: { text: { type: "string", maxLength: 64 } },
      };
      const manifest = (name, change = {}) => ({
        schemaVersion: 1,
        id: newId(),
        name,
        version: "1.0.0",
        description: "Settlement proof",
        inputSchema: schema,
        outputSchema: schema,
        permissions: ["project.read"],
        capabilities: ["audio"],
        estimatedCostMicros: 0,
        maximumCostMicros: RESERVED,
        timeoutMs: 20000,
        mutating: false,
        validationRules: [],
        ...change,
      });
      const plain = manifest("settle.plain");
      const checked = manifest("settle.checked", { validationCostMicros: CHARGE });
      const brief = manifest("settle.brief", { validationCostMicros: CHARGE, timeoutMs: 6000 });
      const local = manifest("settle.local", { timeoutMs: 2000 });
      const roomy = manifest("settle.roomy");
      let effects = 0;
      const echo = {
        start(input) {
          effects++;
          return {
            result: Promise.resolve({ output: input, costMicros: 0 }),
            cancel: async () => undefined,
          };
        },
      };
      // Replaced per case; the registry, consumer and executor stay the production ones.
      let remoteTool = echo,
        localTool = echo,
        beforeStart,
        beforeReceipt,
        delivered;
      const registry = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
      for (const m of [plain, checked, brief])
        registry.register(m, { mode: "remote", target: "media" });
      for (const m of [local, roomy])
        registry.register(m, {
          mode: "in-process",
          tool: { start: (...args) => localTool.start(...args) },
        });
      const authority = new PostgresToolAuthority(pool, async () => {
        throw new ToolError("invalid_subject");
      });
      const audit = new PostgresToolAuditRepository(pool, RESERVED);
      const calls = new PostgresRemoteCallStore(pool);
      const jobs = new PostgresJobRepository(pool);
      const workerCalls = Object.create(calls);
      workerCalls.noteCleanup = async (id, status) => {
        if (status === "unconfirmed") await beforeStart?.(id);
        return calls.noteCleanup(id, status);
      };
      workerCalls.reject = async (id, rejection) => {
        await beforeReceipt?.(id);
        return calls.reject(id, rejection);
      };
      const remoteImplementation = { start: (...args) => remoteTool.start(...args) };
      const consumerFor = (store, tools = registry) =>
        new RemoteToolConsumer(
          tools,
          authority,
          store,
          audit,
          queue,
          new Map([plain, checked, brief].map((m) => [`${m.name}@1.0.0`, remoteImplementation])),
          "media",
        );
      const depsFor = (consumer) => {
        const supervisor = new RemoteToolSupervisor(
          consumer,
          (code) => new PermanentJobError(code),
          () => new JobCancelledError(),
        );
        return {
          jobs,
          queue,
          supervisor: {
            run(envelope, ...rest) {
              delivered = envelope;
              return supervisor.run(envelope, ...rest);
            },
          },
          now: () => instant(BigInt(Date.now())),
          newAttemptId: newId,
        };
      };
      const deps = depsFor(consumerFor(workerCalls));
      const executorFor = (repository, tools = registry, onRecord) =>
        new ToolExecutor(
          tools,
          authority,
          repository,
          new QueueToolDispatcher(
            jobs,
            { enqueue: (i) => enqueueJob(deps, i), cancel: (i) => cancelJob(deps, i) },
            calls,
            repository,
          ),
          4,
          onRecord,
        );
      const executor = executorFor(audit);

      const grant = (project) =>
        pool.query("INSERT INTO project_memberships VALUES ($1,$2,'owner',0)", [project, owner]);
      const revoke = (project) =>
        pool.query("DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2", [
          project,
          owner,
        ]);
      /** Every project can hold exactly one full reservation, so any leak blocks the next call. */
      const newProject = async () => {
        const project = newId();
        await pool.query(
          "INSERT INTO projects(id,name,created_at,updated_at) VALUES ($1,'settlement',0,0)",
          [project],
        );
        await grant(project);
        return project;
      };
      const callFor = (project, m) => ({
        name: m.name,
        version: m.version,
        callerId: owner,
        projectId: project,
        resource: { kind: "project", id: project },
        input: { text: "مرحبا" },
      });
      const work = (worker = deps) =>
        runNextJob(worker, "tools-media-v1", { modulePath: "fixed", exportName: "fixed" });
      const consumeUntilSettled = async (outcome, worker) => {
        let done = false;
        void outcome.finally(() => {
          done = true;
        });
        while (!done) {
          await work(worker);
          await delay(10);
        }
        return outcome;
      };
      const only = async (project) => {
        const rows = await audit.list(project, 100);
        assert.equal(rows.length, 1);
        return rows[0];
      };
      const history = async (id) =>
        (
          await pool.query(
            `SELECT sequence,kind,previous_micros::int AS previous,cost_micros::int AS cost,cost_basis,evidence
            FROM tool_budget_transitions WHERE execution_id=$1 ORDER BY sequence`,
            [id],
          )
        ).rows;
      const exposure = async (project) =>
        (
          await pool.query(
            "SELECT COALESCE(sum(cost_micros),0)::int AS n FROM tool_cost_reservations WHERE project_id=$1",
            [project],
          )
        ).rows[0].n;
      const expired = (id) =>
        until(
          async () =>
            (
              await pool.query(
                "SELECT admission_deadline_at_ms <= (extract(epoch FROM clock_timestamp())*1000)::bigint AS expired FROM tool_executions WHERE id=$1",
                [id],
              )
            ).rows[0].expired,
          "admission expiry",
        );
      const spawn = (script, config) => {
        const child = fork(path.join(root, "tests/integration/support", script), [], {
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          env: {
            PATH: process.env.PATH,
            DATABASE_URL: pg.url,
            REDIS_URL: redis.url,
            TOOL_TEST_SCHEMA: namespace,
          },
        });
        children.add(child);
        const messages = [];
        child.on("message", (m) => messages.push(m));
        const ended = new Promise((resolve) =>
          child.once("exit", (code, signal) => {
            children.delete(child);
            resolve({ code, signal });
          }),
        );
        child.send(config);
        return {
          messages,
          ended,
          reached: (stage) => until(() => messages.find((m) => m.stage === stage), stage),
          release: () => child.send({}),
          kill: async () => {
            child.kill("SIGKILL");
            assert.equal((await ended).signal, "SIGKILL");
          },
        };
      };
      /** Fresh OS coordinators race three in-process ones, all released together. Every one must
       * finish its recovery, and nothing recovers again before the caller checks durable state. */
      const recoverConcurrently = async (
        manifests,
        id,
        inProcess = false,
        coordinators = [executor, executor, executor],
      ) => {
        const fresh = manifests.map((m) =>
          spawn("tool-coordinator.cjs", {
            mode: inProcess ? "recover" : "recover-concurrent",
            manifest: m,
            inProcess,
            awaitRelease: true,
          }),
        );
        await Promise.all(fresh.map((c) => c.reached("ready")));
        for (const c of fresh) c.release();
        if (!inProcess) {
          // Both hold a settlement decision for the same still-running audit before either writes.
          await Promise.all(fresh.map((c) => c.reached("settlement-ready")));
          assert.equal((await audit.get(id)).outcome, "running");
          for (const c of fresh) c.release();
        }
        const reported = await Promise.all([
          ...coordinators.map((c) => c.recover()),
          ...fresh.map(async (c) => {
            assert.deepEqual(await c.ended, { code: 0, signal: null });
            const failures = c.messages.filter((m) => /error/.test(m.stage));
            assert.deepEqual(failures, [], "Child recovery must not fail");
            return (await c.reached("recovered")).rows;
          }),
        ]);
        const durable = await audit.get(id);
        const claims = reported.map((rows) => rows.filter((r) => r.id === id));
        // An admission is claimed under its row lock by exactly one coordinator. Coordinators
        // that settle the same terminal Job all report the one durable settlement.
        if (inProcess) assert.equal(claims.flat().length, 1);
        else for (const claim of claims.slice(coordinators.length)) assert.equal(claim.length, 1);
        for (const row of claims.flat()) assert.deepEqual(row, durable);
      };
      const startCount = async (id) =>
        (await pool.query("SELECT start_count FROM tool_remote_calls WHERE execution_id=$1", [id]))
          .rows[0].start_count;
      const blockedWriters = (n) =>
        until(
          async () =>
            (
              await bootstrap.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0",
              )
            ).rows[0].n === n,
          `${n} blocked writers`,
        );
      /** Issues one write that waits for the audit lock while `during` runs. */
      const behindAuditLock = async (id, write, during) => {
        const holder = await pool.connect();
        let released = false;
        try {
          await holder.query("BEGIN");
          assert.equal((await holder.query(AUDIT_LOCK, [id])).rowCount, 1);
          const writing = outcomeOf(write());
          await blockedWriters(1);
          await during();
          await holder.query("COMMIT");
          released = true;
          const { value, error } = await writing;
          if (error) throw error;
          return value;
        } finally {
          holder.release(!released);
        }
      };
      /** Production recovery settles first; the write waits for its uncommitted transaction. */
      const behindRecovery = async (id, write) => {
        let writing;
        const recovering = new PostgresToolAuditRepository(
          {
            connect: async () => {
              const client = await pool.connect();
              return {
                query: async (...args) => {
                  if (args[0] === "COMMIT") {
                    writing = outcomeOf(write());
                    await blockedWriters(1);
                  }
                  return client.query(...args);
                },
                release: () => client.release(),
              };
            },
          },
          RESERVED,
        );
        assert.equal((await recovering.recoverAdmissions(1, id)).length, 1);
        const { value, error } = await writing;
        if (error) throw error;
        return value;
      };
      /** Queues two writers behind one held row lock; PostgreSQL grants it in arrival order. */
      const inOrder = async (lockSql, id, first, second) => {
        const holder = await pool.connect();
        let released = false;
        try {
          await holder.query("BEGIN");
          assert.equal((await holder.query(lockSql, [id])).rowCount, 1);
          const one = outcomeOf(first());
          await blockedWriters(1);
          const two = outcomeOf(second());
          await blockedWriters(2);
          await holder.query("COMMIT");
          released = true;
          return await Promise.all([one, two]);
        } finally {
          holder.release(!released);
        }
      };
      const AUDIT_LOCK = "SELECT 1 FROM tool_executions WHERE id=$1 FOR UPDATE";
      const CALL_LOCK = "SELECT 1 FROM tool_remote_calls WHERE execution_id=$1 FOR UPDATE";
      const assertSettled = async (id, project, expected) => {
        const row = await audit.get(id);
        assert.equal(row.outcome, expected.outcome);
        assert.equal(row.code, expected.code);
        assert.equal(row.costMicros, expected.cost);
        assert.equal(row.costBasis, expected.basis);
        if (expected.cleanup) assert.equal(row.cleanupStatus, expected.cleanup);
        const entries = [opened, settled(expected.cost, expected.basis, expected.evidence)];
        assert.deepEqual(await history(id), entries);
        assert.equal(await exposure(project), expected.cost);
        await Promise.all([executor.recover(), executor.recover(), executor.recover()]);
        assert.deepEqual(await audit.get(id), row);
        assert.deepEqual(await history(id), entries);
        return row;
      };
      const notStarted = {
        cost: 0,
        basis: "none",
        evidence: "remote_not_started",
        cleanup: "not_required",
      };
      const retained = { cost: RESERVED, basis: "reserved", evidence: "effects_unconfirmed" };
      const assertBudgetBlocked = async (project, m) => {
        const { error } = await consumeUntilSettled(
          outcomeOf(executor.execute(callFor(project, m))),
        );
        assert.equal(error?.code, "budget_exceeded");
      };
      const assertBudgetUsable = async (project, m) => {
        const { value, error } = await consumeUntilSettled(
          outcomeOf(executor.execute(callFor(project, m))),
        );
        assert.equal(error, undefined);
        assert.equal(value.record.outcome, "succeeded");
      };
      const revokeWhileQueued = async (project) => {
        const outcome = outcomeOf(executor.execute(callFor(project, plain)));
        await until(
          async () =>
            (
              await pool.query("SELECT 1 FROM jobs WHERE subject_id=$1 AND status='Queued'", [
                project,
              ])
            ).rowCount === 1,
          "queued job",
        );
        await revoke(project);
        // Wrapped: returning the bare promise would wait for a settlement that needs a worker.
        return { outcome };
      };

      check(
        "QA49-L2: repeated revocation before pickup stays denied and never exhausts the budget",
        async () => {
          const project = await newProject(),
            first = effects;
          const seen = new Set();
          for (let round = 0; round < 3; round++) {
            const { outcome } = await revokeWhileQueued(project);
            const { error } = await consumeUntilSettled(outcome);
            assert.equal(error?.code, "denied");
            const row = (await audit.list(project, 100)).find(
              (r) => r.jobId !== null && !seen.has(r.id),
            );
            seen.add(row.id);
            await assertSettled(row.id, project, {
              ...notStarted,
              outcome: "failed",
              code: "denied",
            });
            const job = await jobs.findById(jobId(row.id));
            assert.equal(job.status, "Failed");
            assert.equal(job.failureReason, "denied");
            assert.equal((await jobs.listAttempts(row.id)).length, 1);
            assert.equal(await calls.result(row.id), null);
            await assert.rejects(executor.execute(callFor(project, plain)), { code: "denied" });
            await grant(project);
          }
          assert.equal(effects, first);
          await assertBudgetUsable(project, plain);
          assert.equal(effects, first + 1);
        },
      );

      check(
        "QA49-L2: a denied job whose coordinator died settles once under concurrent recovery",
        async () => {
          const project = await newProject(),
            first = effects;
          const child = spawn("tool-coordinator.cjs", {
            mode: "execute",
            manifest: plain,
            call: callFor(project, plain),
            pauseEnqueue: true,
          });
          const { id } = await child.reached("queued");
          await child.kill();
          await revoke(project);
          await until(async () => {
            await work();
            return (await jobs.findById(jobId(id))).status === "Failed";
          }, "denied job");
          assert.equal((await audit.get(id)).outcome, "running");
          assert.deepEqual(await history(id), [opened]);
          await recoverConcurrently([plain, plain], id);
          await assertSettled(id, project, { ...notStarted, outcome: "failed", code: "denied" });
          assert.equal(effects, first);
        },
      );

      check(
        "revocation after an attempt started keeps the exposure and the denied outcome",
        async () => {
          const project = await newProject(),
            first = effects;
          remoteTool = {
            start() {
              effects++;
              return {
                result: revoke(project).then(() => {
                  throw new Error("transient after a possible effect");
                }),
                cancel: async () => undefined,
              };
            },
          };
          try {
            const { error } = await consumeUntilSettled(
              outcomeOf(executor.execute(callFor(project, plain))),
            );
            assert.equal(error?.code, "denied");
          } finally {
            remoteTool = echo;
          }
          assert.equal(effects, first + 1);
          const { id } = await only(project);
          await assertSettled(id, project, { ...retained, outcome: "failed", code: "denied" });
          assert.equal((await jobs.listAttempts(id)).length, 2);
          await grant(project);
          await assertBudgetBlocked(project, plain);
        },
      );

      check("a stale worker cannot start work after its reservation was released", async () => {
        const project = await newProject(),
          first = effects;
        beforeStart = async (id) => {
          // Another worker settled this Job while this one was paused before its start marker.
          await pool.query(
            "UPDATE jobs SET status='Failed',failure_reason='denied',updated_at=updated_at+1 WHERE id=$1",
            [id],
          );
          await until(
            async () => (await audit.get(id)).outcome !== "running",
            "settlement before late start",
          );
        };
        try {
          const { error } = await consumeUntilSettled(
            outcomeOf(executor.execute(callFor(project, plain))),
          );
          assert.equal(error?.code, "denied");
          const { id } = await only(project);
          await until(async () => (await work()) === "idle", "stale worker drained");
          await assert.rejects(calls.noteCleanup(id, "unconfirmed"), { code: "cancelled" });
          await assertSettled(id, project, { ...notStarted, outcome: "failed", code: "denied" });
        } finally {
          beforeStart = undefined;
        }
        assert.equal(effects, first);
      });

      for (const [stage, expected] of [
        ["before-start", notStarted],
        ["after-start", retained],
      ])
        check(`worker SIGKILL ${stage}, then revocation before redelivery`, async () => {
          const project = await newProject(),
            first = effects;
          const worker = spawn("tool-worker.cjs", { manifest: plain, pause: stage });
          const outcome = outcomeOf(executor.execute(callFor(project, plain)));
          await worker.reached(stage);
          await worker.kill();
          await revoke(project);
          assert.equal((await consumeUntilSettled(outcome)).error?.code, "denied");
          const { id } = await only(project);
          await assertSettled(id, project, { ...expected, outcome: "failed", code: "denied" });
          assert.equal((await jobs.listAttempts(id)).length, 2);
          assert.equal(effects, first);
        });

      const refuse = (cancel = async () => undefined) => ({
        start() {
          effects++;
          return { result: Promise.reject(new ToolError("invalid_input")), cancel };
        },
      });
      const validation = {
        cost: CHARGE,
        basis: "validation",
        evidence: "validation_receipt",
        cleanup: "succeeded",
      };
      check(
        "QA53-L3: a validation-only rejection settles at the declared nonzero charge",
        async () => {
          const project = await newProject();
          remoteTool = refuse();
          try {
            const { error } = await consumeUntilSettled(
              outcomeOf(executor.execute(callFor(project, checked))),
            );
            assert.equal(error?.code, "invalid_input");
          } finally {
            remoteTool = echo;
          }
          const { id } = await only(project);
          await assertSettled(id, project, {
            ...validation,
            outcome: "failed",
            code: "invalid_input",
          });
          assert.equal((await jobs.listAttempts(id)).length, 1);
          assert.equal(await calls.result(id), null);
        },
      );

      check(
        "a rejection without declaration, cleanup or a single start keeps the reservation",
        async () => {
          const failingCleanup = async () => {
            throw new Error("cleanup");
          };
          let starts = 0;
          const transientFirst = {
            start(...args) {
              if (++starts > 1) return refuse().start(...args);
              return {
                result: Promise.reject(new Error("transient after a possible effect")),
                cancel: async () => undefined,
              };
            },
          };
          for (const [m, implementation, cleanup, attempts] of [
            [plain, refuse(), "succeeded", 1],
            [checked, refuse(failingCleanup), "failed", 1],
            [checked, transientFirst, "succeeded", 2],
          ]) {
            const project = await newProject();
            remoteTool = implementation;
            try {
              const { error } = await consumeUntilSettled(
                outcomeOf(executor.execute(callFor(project, m))),
              );
              assert.equal(error?.code, "invalid_input");
            } finally {
              remoteTool = echo;
            }
            const { id } = await only(project);
            await assertSettled(id, project, {
              ...retained,
              cleanup,
              outcome: "failed",
              code: "invalid_input",
            });
            assert.equal((await jobs.listAttempts(id)).length, attempts);
            assert.equal(await calls.rejection(id), null);
          }
        },
      );

      check(
        "worker SIGKILL after the rejection receipt: redelivery reuses it without new work",
        async () => {
          const project = await newProject(),
            first = effects;
          const worker = spawn("tool-worker.cjs", {
            manifest: checked,
            rejectInput: true,
            pause: "after-receipt",
          });
          const outcome = outcomeOf(executor.execute(callFor(project, checked)));
          await worker.reached("after-receipt");
          assert.equal(worker.messages.filter((m) => m.stage === "effect").length, 1);
          await worker.kill();
          assert.equal((await consumeUntilSettled(outcome)).error?.code, "invalid_input");
          assert.equal(effects, first);
          const { id } = await only(project);
          await assertSettled(id, project, {
            ...validation,
            outcome: "failed",
            code: "invalid_input",
          });
          assert.equal((await jobs.listAttempts(id)).length, 2);
        },
      );

      const localUnused = {
        cost: 0,
        basis: "none",
        evidence: "in_process_not_started",
        cleanup: "not_required",
        outcome: "timed_out",
        code: "timed_out",
      };
      const localRetained = {
        ...retained,
        cleanup: "unconfirmed",
        outcome: "timed_out",
        code: "timed_out",
      };
      for (const stage of ["after-reserve", "before-start", "after-start"])
        check(
          `QA49-L3: in-process SIGKILL ${stage}, fenced recovery and budget competition`,
          async () => {
            const project = await newProject(),
              first = effects;
            const child = spawn("tool-coordinator.cjs", {
              mode: "execute",
              manifest: local,
              inProcess: true,
              call: callFor(project, local),
              pauseAdmission: stage,
            });
            const { id } = await child.reached(stage);
            await child.kill();
            await expired(id);
            if (stage === "after-reserve") {
              const interrupted = spawn("tool-coordinator.cjs", {
                mode: "recover",
                manifest: local,
                inProcess: true,
                pauseAdmission: "recovery-transaction",
              });
              await interrupted.reached("recovery-transaction");
              await interrupted.kill();
              assert.equal((await audit.get(id)).outcome, "running");
              assert.deepEqual(await history(id), [opened]);
              assert.equal(await exposure(project), RESERVED);
            }
            await recoverConcurrently([local, local], id, true);
            const row = await assertSettled(
              id,
              project,
              stage === "after-start" ? localRetained : localUnused,
            );
            assert.equal(row.finishedAtMs, row.startedAtMs + local.timeoutMs);
            assert.equal(effects, first);
            if (stage === "after-start") return assertBudgetBlocked(project, local);
            let release;
            const held = new Promise((resolve) => (release = resolve));
            localTool = {
              start(input) {
                effects++;
                return {
                  result: held.then(() => ({ output: input, costMicros: 0 })),
                  cancel: async () => undefined,
                };
              },
            };
            try {
              const contenders = [0, 1].map(() =>
                outcomeOf(executor.execute(callFor(project, local))),
              );
              assert.equal((await Promise.race(contenders)).error?.code, "budget_exceeded");
              release();
              const results = await Promise.all(contenders);
              assert.equal(results.filter((r) => r.value).length, 1);
              assert.equal(effects, first + 1);
            } finally {
              release();
              localTool = echo;
            }
          },
        );

      check("a coordinator that resumes after its deadline never starts", async () => {
        const project = await newProject(),
          first = effects;
        const late = Object.create(audit);
        let resumed;
        late.markStarted = (id, ownerId) =>
          (resumed = expired(id)
            .then(() => Promise.all([executor.recover(), executor.recover()]))
            .then(() => audit.markStarted(id, ownerId)));
        const { error } = await outcomeOf(executorFor(late).execute(callFor(project, local)));
        assert.equal(error?.code, "timed_out");
        await assert.rejects(resumed, { code: "timed_out" });
        assert.equal(effects, first);
        await assertSettled((await only(project)).id, project, localUnused);
      });

      /** Production repository calls without an executor, to line up exact interleavings. */
      const admit = async (
        project,
        m,
        mode,
        leaseMs,
        { cost = RESERVED, charge = m.validationCostMicros, bound = {} } = {},
      ) => {
        const id = newId(),
          ownerId = newId(),
          startedAtMs = Date.now(),
          input = { text: "race" };
        await audit.begin(
          {
            schemaVersion: 1,
            id,
            callerId: owner,
            projectId: project,
            toolName: m.name,
            toolVersion: m.version,
            inputHash: contentHash(input),
            startedAtMs,
            finishedAtMs: null,
            durationMs: null,
            outcome: "running",
            code: null,
            costMicros: 0,
            jobId: null,
            cleanupStatus: "not_required",
            cleanupCode: null,
            stopCode: null,
            costBasis: "none",
          },
          { ownerId, deadlineAtMs: startedAtMs + leaseMs, mode },
        );
        await audit.reserve(id, project, cost, ownerId);
        if (mode === "remote") {
          const { fingerprint } = registry.lookup(m.name, m.version);
          const terms = {
            executionId: id,
            callerId: owner,
            projectId: project,
            resource: { kind: "project", id: project },
            name: m.name,
            version: m.version,
            fingerprint,
            input,
            inputHash: contentHash(input),
            queueName: "tools-media-v1",
            timeoutMs: m.timeoutMs,
            validationCostMicros: charge,
            ...bound,
          };
          // JSON has no undefined: an undeclared or withheld term is absent.
          for (const key of Object.keys(terms)) if (terms[key] === undefined) delete terms[key];
          await calls.put(terms);
          await audit.attachJob(id, id, ownerId);
          const queued = Job.create(
            jobId(id),
            { kind: "project", projectId: projectId(project) },
            instant(BigInt(Date.now())),
            {
              queueName: "tools-media-v1",
              jobType: "tool.execute.v1",
              idempotencyKey: `tool:${id}:${fingerprint}`,
              payload: { schemaVersion: 1, executionId: id },
              timeoutMs: m.timeoutMs,
              maxAttempts: 3,
            },
          );
          await jobs.save(queued);
          await jobs.save(queued.start(instant(BigInt(Date.now()))));
        }
        return { id, ownerId };
      };

      const endJob = async (id, end) => {
        const job = await jobs.findById(jobId(id));
        await jobs.save(end(job, instant(BigInt(Math.max(Date.now(), Number(job.updatedAt))))));
      };
      const failJob = (id, reason) => endJob(id, (job, at) => job.fail(at, reason));
      const receipt = { code: "invalid_input", costMicros: CHARGE };
      /** One acknowledged start whose rejection receipt is committed while its Job still runs. */
      const admitRejected = async (options) => {
        const project = await newProject();
        const { id } = await admit(project, checked, "remote", 20000, options);
        await calls.noteCleanup(id, "unconfirmed");
        await calls.noteCleanup(id, "succeeded");
        await calls.reject(id, receipt);
        assert.deepEqual(await calls.rejection(id), receipt);
        return { project, id };
      };

      check(
        "QA-FUQF20-1: a receipt pays only for a Job and audit that failed on input",
        async () => {
          const failed = (reason) => (id) => failJob(id, reason);
          const cancelled = (id) => endJob(id, (job, at) => job.cancel(at));
          for (const [end, outcome, code, expected] of [
            [failed("invalid_input"), "failed", "invalid_input", validation],
            [async () => undefined, "failed", "invalid_input", retained],
            [failed("invalid_input"), "timed_out", "timed_out", retained],
            [failed("invalid_input"), "cancelled", "cancelled", retained],
            [failed("invalid_input"), "failed", "denied", retained],
            [failed("invalid_input"), "failed", "remote_binding_mismatch", retained],
            [failed("denied"), "failed", "denied", retained],
            [failed("denied"), "failed", "invalid_input", retained],
            [failed("timed_out"), "timed_out", "timed_out", retained],
            [failed("worker failed"), "failed", "invalid_input", retained],
            [cancelled, "cancelled", "cancelled", retained],
          ]) {
            const { project, id } = await admitRejected();
            await end(id);
            await audit.finish(id, outcome, code, RESERVED, { costBasis: "reserved" });
            await assertSettled(id, project, { ...expected, cleanup: "succeeded", outcome, code });
          }
        },
      );

      for (const [cause, m, expected] of [
        ["denial", checked, { outcome: "failed", code: "denied" }],
        ["cancellation", checked, { outcome: "cancelled", code: "cancelled" }],
        ["timeout", brief, { outcome: "timed_out", code: "timed_out" }],
      ])
        check(`QA-FUQF20-1: ${cause} after a worker's receipt keeps the reservation`, async () => {
          const project = await newProject(),
            first = effects;
          const worker = spawn("tool-worker.cjs", {
            manifest: m,
            rejectInput: true,
            pause: "after-receipt",
          });
          await worker.reached("ready");
          const controller = new AbortController();
          const outcome = outcomeOf(executor.execute(callFor(project, m), controller.signal));
          await worker.reached("after-receipt");
          await worker.kill();
          const { id } = await only(project);
          assert.deepEqual(await calls.rejection(id), receipt);
          if (cause === "denial") await revoke(project);
          if (cause === "cancellation") controller.abort();
          if (cause === "timeout") await expired(id);
          assert.equal((await consumeUntilSettled(outcome)).error?.code, expected.code);
          await assertSettled(id, project, { ...retained, ...expected, cleanup: "succeeded" });
          assert.deepEqual(await calls.rejection(id), receipt);
          assert.equal(effects, first);
        });

      check("QA-FUQF20-2: a receipt and a start marker serialize in either order", async () => {
        for (const receiptFirst of [true, false]) {
          const project = await newProject();
          const { id } = await admit(project, checked, "remote", 20000);
          await calls.noteCleanup(id, "unconfirmed");
          await calls.noteCleanup(id, "succeeded");
          const reject = () => calls.reject(id, receipt);
          const start = () => calls.noteCleanup(id, "unconfirmed");
          const results = await inOrder(
            CALL_LOCK,
            id,
            ...(receiptFirst ? [reject, start] : [start, reject]),
          );
          const [rejected, started] = receiptFirst ? results : results.toReversed();
          assert.equal(rejected.error, undefined);
          assert.equal(started.error?.code, receiptFirst ? "cancelled" : undefined);
          assert.deepEqual(await calls.rejection(id), receiptFirst ? receipt : null);
          assert.equal(await startCount(id), receiptFirst ? 1 : 2);
          // The Job and audit are still live: only the receipt closes further starts.
          if (receiptFirst) {
            await assert.rejects(start(), { code: "cancelled" });
            assert.equal(await calls.cleanup(id), "succeeded");
          }
          await failJob(id, "invalid_input");
          await Promise.all(
            [0, 1, 2].map(() =>
              audit.finish(id, "failed", "invalid_input", RESERVED, { costBasis: "reserved" }),
            ),
          );
          await assertSettled(id, project, {
            ...(receiptFirst ? validation : { ...retained, cleanup: "unconfirmed" }),
            outcome: "failed",
            code: "invalid_input",
          });
        }
      });

      check(
        "QA-FUQF20-2: a delivery overtaken by a receipt returns it without starting",
        async () => {
          const project = await newProject(),
            first = effects;
          let overtaking;
          remoteTool = refuse();
          // The BullMQ delivery has read "no receipt" and is paused before its start marker, while
          // another worker takes the same envelope through the real consumer and PostgreSQL.
          beforeStart = async () => {
            beforeStart = undefined;
            overtaking = await outcomeOf(
              consumerFor(calls).handle(delivered, new AbortController().signal),
            );
          };
          try {
            const { error } = await consumeUntilSettled(
              outcomeOf(executor.execute(callFor(project, checked))),
            );
            assert.equal(error?.code, "invalid_input");
          } finally {
            remoteTool = echo;
            beforeStart = undefined;
          }
          assert.equal(overtaking.error?.code, "invalid_input");
          assert.equal(effects, first + 1);
          const { id } = await only(project);
          assert.equal(await startCount(id), 1);
          assert.equal((await jobs.listAttempts(id)).length, 1);
          await assertSettled(id, project, {
            ...validation,
            outcome: "failed",
            code: "invalid_input",
          });
        },
      );

      check("QA-FUQF20-2: a start that overtakes the receipt voids the discount", async () => {
        const project = await newProject();
        remoteTool = refuse();
        beforeReceipt = (id) => calls.noteCleanup(id, "unconfirmed");
        try {
          const { error } = await consumeUntilSettled(
            outcomeOf(executor.execute(callFor(project, checked))),
          );
          assert.equal(error?.code, "invalid_input");
        } finally {
          remoteTool = echo;
          beforeReceipt = undefined;
        }
        const { id } = await only(project);
        assert.equal(await calls.rejection(id), null);
        assert.equal(await startCount(id), 2);
        await assertSettled(id, project, {
          ...retained,
          cleanup: "unconfirmed",
          outcome: "failed",
          code: "invalid_input",
        });
      });

      check("the bound charge rounds up and is the only amount a receipt can carry", async () => {
        const store = (id, amount) =>
          pool.query(
            "UPDATE tool_remote_calls SET rejection_code='invalid_input',rejection_cost_micros=$2 WHERE execution_id=$1",
            [id, amount],
          );
        for (const [cost, charge] of [
          [1, 1],
          [9, 1],
          [10, 1],
          [11, 2],
        ]) {
          const project = await newProject();
          const { id } = await admit(project, checked, "remote", 20000, { cost, charge });
          await calls.noteCleanup(id, "unconfirmed");
          await calls.noteCleanup(id, "succeeded");
          await calls.reject(id, { code: "invalid_input", costMicros: charge + 1 });
          assert.equal(await calls.rejection(id), null);
          await assert.rejects(store(id, charge + 1), /tool_remote_calls_rejection_complete/);
          const bound = { code: "invalid_input", costMicros: charge };
          await Promise.all([calls.reject(id, bound), calls.reject(id, bound)]);
          await calls.reject(id, { code: "invalid_input", costMicros: charge + 1 });
          await assert.rejects(store(id, charge + 1), /remote_rejection_immutable/);
          assert.deepEqual(await calls.rejection(id), bound);
          await failJob(id, "invalid_input");
          const row = await audit.finish(id, "failed", "invalid_input", cost);
          assert.equal(row.costMicros, charge);
          assert.equal(row.costBasis, "validation");
          assert.equal(await exposure(project), charge);
          assert.deepEqual(await history(id), [
            { ...opened, cost },
            { ...settled(charge, "validation", "validation_receipt"), previous: cost },
          ]);
        }
        // Without a declaration there is no amount a receipt could match.
        const { id } = await admit(await newProject(), plain, "remote", 20000);
        await calls.noteCleanup(id, "unconfirmed");
        await calls.noteCleanup(id, "succeeded");
        await calls.reject(id, receipt);
        assert.equal(await calls.rejection(id), null);
        await assert.rejects(store(id, CHARGE), /tool_remote_calls_rejection_complete/);
        await audit.finish(id, "failed", "remote_failed", RESERVED);
      });

      const registryWith = (change, target = "media") => {
        const other = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
        other.register({ ...checked, ...change }, { mode: "remote", target });
        return other;
      };
      const repriced = { ...checked, validationCostMicros: 5 * CHARGE };
      const upgraded = executorFor(audit, registryWith(repriced));
      const registryless = executorFor(audit, new ToolRegistry());
      const mismatch = { outcome: "failed", code: "remote_binding_mismatch" };

      /** The real worker ends the Job on a rejection; its coordinator is lost before settlement. */
      const rejectedBeforeSettlement = async ({ sigkill = false } = {}) => {
        const project = await newProject(),
          first = effects;
        remoteTool = refuse();
        try {
          if (sigkill) {
            const child = spawn("tool-coordinator.cjs", {
              mode: "execute",
              manifest: checked,
              call: callFor(project, checked),
            });
            const paused = () => child.messages.some((m) => m.stage === "before-finish");
            await until(async () => paused() || (await work(), paused()), "settlement pause");
            await child.kill();
          } else {
            const lost = Object.create(audit);
            lost.finish = async () => {
              throw new Error("coordinator lost");
            };
            const { error } = await consumeUntilSettled(
              outcomeOf(executorFor(lost).execute(callFor(project, checked))),
            );
            assert.equal(error?.code, "audit_recovery_failed");
          }
        } finally {
          remoteTool = echo;
        }
        const { id, outcome } = await only(project);
        assert.equal(outcome, "running");
        assert.deepEqual(await history(id), [opened]);
        assert.deepEqual(await calls.rejection(id), receipt);
        const job = await jobs.findById(jobId(id));
        assert.equal(job.status, "Failed");
        assert.equal(job.failureReason, "invalid_input");
        return {
          id,
          /** F 1000 to V 100 at the Job's own time, unchanged by replay under any registry. */
          assertCharged: async () => {
            const row = await assertSettled(id, project, {
              ...validation,
              outcome: "failed",
              code: "invalid_input",
            });
            const entries = await history(id);
            assert.equal(entries[1].previous - entries[1].cost, 900);
            assert.equal(row.finishedAtMs, Number(job.updatedAt));
            for (const replay of [upgraded, registryless, executor]) {
              await replay.recover();
              assert.deepEqual(await audit.get(id), row);
              assert.deepEqual(await history(id), entries);
            }
            assert.equal(effects, first + 1);
            assert.equal(await startCount(id), 1);
            assert.equal((await jobs.listAttempts(id)).length, 1);
          },
        };
      };

      check(
        "QA-FUQF20B-1: a terminal rejection settles alike under every recovery registry",
        async () => {
          for (const coordinator of [
            executor,
            upgraded,
            executorFor(audit, registryWith({ timeoutMs: 5000 }, "ai")),
            registryless,
          ]) {
            const { id, assertCharged } = await rejectedBeforeSettlement();
            const recovered = await coordinator.recover();
            assert.deepEqual(
              recovered.map((r) => r.id),
              [id],
            );
            await assertCharged();
          }
        },
      );

      check(
        "QA-FUQF20B-1: old, new and registryless coordinators race one rejection after coordinator SIGKILL",
        async () => {
          for (let round = 0; round < 2; round++) {
            const { id, assertCharged } = await rejectedBeforeSettlement({ sigkill: true });
            await recoverConcurrently([checked, repriced], id, false, [
              executor,
              upgraded,
              registryless,
            ]);
            await assertCharged();
          }
        },
      );

      check("QA-FUQF20B-1: a receipt with a wrong or missing binding keeps F", async () => {
        for (const bound of [
          { fingerprint: registry.lookup(plain.name, plain.version).fingerprint },
          { queueName: "tools-ai-v1" },
          { timeoutMs: checked.timeoutMs + 1 },
          { name: plain.name },
          { callerId: newId() },
          // Admitted without the terms: they are not taken from today's registry.
          { queueName: undefined, timeoutMs: undefined },
        ])
          for (const coordinator of [executor, upgraded, registryless]) {
            const { project, id } = await admitRejected({ bound });
            await failJob(id, "invalid_input");
            await coordinator.recover();
            await assertSettled(id, project, { ...retained, ...mismatch, cleanup: "succeeded" });
          }
        // The bound terms cannot be edited afterwards, not even together with a matching hash.
        const { id } = await admitRejected();
        const call = { ...(await calls.get(id)), validationCostMicros: 1 };
        for (const [sql, values] of [
          ["call=$2::jsonb,binding_hash=$3", [JSON.stringify(call), contentHash(call)]],
          ["call=$2::jsonb", [JSON.stringify(call)]],
          ["binding_hash=$2", [contentHash(call)]],
        ])
          await assert.rejects(
            pool.query(`UPDATE tool_remote_calls SET ${sql} WHERE execution_id=$1`, [
              id,
              ...values,
            ]),
            /remote_binding_immutable/,
          );
        assert.equal((await calls.get(id)).validationCostMicros, CHARGE);
        await audit.finish(id, "failed", "remote_failed", RESERVED);
      });

      check("QA-FUQF20B-1: a receipt without its own terminal failure keeps F", async () => {
        const cancelJobRow = (id) => endJob(id, (job, at) => job.cancel(at));
        const failed = (reason) => (id) => failJob(id, reason);
        const cancelled = { outcome: "cancelled", code: "cancelled" };
        const denied = { outcome: "failed", code: "denied" };
        const timedOut = { outcome: "timed_out", code: "timed_out" };
        for (const [coordinator, end, expected] of [
          [executor, failed("denied"), denied],
          [upgraded, failed("denied"), mismatch],
          [executor, cancelJobRow, cancelled],
          [upgraded, cancelJobRow, mismatch],
          [executor, failed("timed_out"), timedOut],
          [registryless, failed("timed_out"), timedOut],
          // A persisted timeout decides the outcome even when the Job then fails on input.
          ...[executor, upgraded, registryless].map((c) => [
            c,
            async (id) => {
              await audit.requestStop(id, "timed_out");
              await failJob(id, "invalid_input");
            },
            timedOut,
          ]),
        ]) {
          const { project, id } = await admitRejected();
          // The Job is still Running: its receipt settles nothing yet.
          await coordinator.recover();
          assert.equal((await audit.get(id)).outcome, "running");
          assert.deepEqual(await history(id), [opened]);
          await end(id);
          await coordinator.recover();
          await assertSettled(id, project, { ...retained, ...expected, cleanup: "succeeded" });
        }
      });

      check("QA-FUQF20B-1: a retry on a changed worker ends the receipt's discount", async () => {
        const project = await newProject(),
          first = effects;
        const worker = spawn("tool-worker.cjs", {
          manifest: checked,
          rejectInput: true,
          pause: "after-receipt",
        });
        const outcome = outcomeOf(executor.execute(callFor(project, checked)));
        await worker.reached("after-receipt");
        await worker.kill();
        const { error } = await consumeUntilSettled(
          outcome,
          depsFor(consumerFor(calls, registryWith(repriced))),
        );
        assert.equal(error?.code, "remote_binding_mismatch");
        const { id } = await only(project);
        assert.deepEqual(await calls.rejection(id), receipt);
        assert.equal(await startCount(id), 1);
        assert.equal(effects, first);
        await assertSettled(id, project, { ...retained, ...mismatch, cleanup: "succeeded" });
      });

      check("a new default after admission never reprices a retry or a settlement", async () => {
        const past = await admitRejected();
        await failJob(past.id, "invalid_input");
        await audit.finish(past.id, "failed", "invalid_input", RESERVED);
        const before = [await audit.get(past.id), await history(past.id)];

        // A queued call from before the change: the new worker refuses it before any start.
        const project = await newProject(),
          first = effects;
        const { error } = await consumeUntilSettled(
          outcomeOf(executor.execute(callFor(project, checked))),
          depsFor(consumerFor(calls, registryWith(repriced))),
        );
        assert.equal(error?.code, "remote_binding_mismatch");
        assert.equal(effects, first);
        await assertSettled((await only(project)).id, project, { ...notStarted, ...mismatch });

        await upgraded.recover();
        assert.deepEqual([await audit.get(past.id), await history(past.id)], before);
      });

      check("start marker and release are mutually exclusive in both forced orders", async () => {
        for (const mode of ["remote", "in-process"])
          for (const startFirst of [true, false]) {
            const project = await newProject();
            const { id, ownerId } = await admit(
              project,
              mode === "remote" ? plain : local,
              mode,
              20000,
            );
            const start = () =>
              mode === "remote"
                ? calls.noteCleanup(id, "unconfirmed")
                : audit.markStarted(id, ownerId);
            const finish = () =>
              audit.finish(id, "cancelled", "cancelled", RESERVED, { costBasis: "reserved" });
            const results = await inOrder(
              AUDIT_LOCK,
              id,
              ...(startFirst ? [start, finish] : [finish, start]),
            );
            const [started, finished] = startFirst ? results : results.toReversed();
            const refusal = mode === "remote" ? "cancelled" : "timed_out";
            assert.equal(started.error?.code, startFirst ? undefined : refusal);
            assert.equal(finished.error, undefined);
            await assertSettled(id, project, {
              ...(startFirst
                ? retained
                : mode === "remote"
                  ? notStarted
                  : { cost: 0, basis: "none", evidence: "in_process_not_started" }),
              cleanup: startFirst && mode === "remote" ? "unconfirmed" : "not_required",
              outcome: "cancelled",
              code: "cancelled",
            });
          }
      });

      check("start marker and release are mutually exclusive when they race", async () => {
        const seen = { remote: new Set(), "in-process": new Set() };
        for (const mode of ["remote", "in-process"])
          for (let i = 0; i < 25; i++) {
            const project = await newProject();
            const { id, ownerId } = await admit(
              project,
              mode === "remote" ? plain : local,
              mode,
              20000,
            );
            const start = () =>
              mode === "remote"
                ? calls.noteCleanup(id, "unconfirmed")
                : audit.markStarted(id, ownerId);
            const finish = () =>
              audit.finish(id, "cancelled", "cancelled", RESERVED, { costBasis: "reserved" });
            const order = i % 2 ? [start, finish] : [finish, start];
            const results = await Promise.allSettled(order.map((run) => run()));
            const started = results[order.indexOf(start)].status === "fulfilled";
            seen[mode].add(started);
            const row = await audit.get(id);
            assert.equal(row.costMicros, started ? RESERVED : 0);
            assert.equal(row.costBasis, started ? "reserved" : "none");
            assert.equal(await exposure(project), row.costMicros);
            assert.equal((await history(id)).length, 2);
          }
        t.diagnostic(
          JSON.stringify({
            remoteOutcomes: [...seen.remote],
            inProcessOutcomes: [...seen["in-process"]],
          }),
        );
      });

      check("late completion cannot reopen or re-settle a recovered execution", async () => {
        const project = await newProject();
        const { id, ownerId } = await admit(project, local, "in-process", 2000);
        await audit.markStarted(id, ownerId);
        await expired(id);
        await Promise.all([executor.recover(), executor.recover(), executor.recover()]);
        const late = await audit.finish(id, "succeeded", null, 1, { costBasis: "actual" });
        assert.equal(late.outcome, "timed_out");
        await assertSettled(id, project, localRetained);
      });

      check(
        "QA-FUQF20-3: a success that waits past its deadline settles as timed out",
        async () => {
          const closed = { ...retained, cleanup: "succeeded" };
          const success = (id) =>
            audit.finish(id, "succeeded", null, 1, {
              cleanupStatus: "succeeded",
              costBasis: "actual",
            });
          // Before the deadline the same write is an ordinary success.
          const live = await newProject();
          const early = await admit(live, local, "in-process", 20000);
          await audit.markStarted(early.id, early.ownerId);
          await success(early.id);
          await assertSettled(early.id, live, {
            cost: 1,
            basis: "actual",
            evidence: "cost_receipt",
            cleanup: "succeeded",
            outcome: "succeeded",
            code: null,
          });
          // The write is issued in time but holds no lock until the deadline has passed.
          const blocked = await newProject();
          const late = await admit(blocked, local, "in-process", 2000);
          await audit.markStarted(late.id, late.ownerId);
          await behindAuditLock(
            late.id,
            () => success(late.id),
            () => expired(late.id),
          );
          const timedOut = { ...closed, outcome: "timed_out", code: "timed_out" };
          const row = await assertSettled(late.id, blocked, timedOut);
          assert.equal(row.finishedAtMs, row.startedAtMs + 2000);
          // A durable stop closes success as well, with its own outcome.
          const stopped = await newProject();
          const halted = await admit(stopped, local, "in-process", 20000);
          await audit.markStarted(halted.id, halted.ownerId);
          await audit.requestStop(halted.id, "cancelled");
          await success(halted.id);
          const cancelled = { ...closed, outcome: "cancelled", code: "cancelled" };
          await assertSettled(halted.id, stopped, cancelled);
        },
      );

      const lateTimeout = { ...retained, outcome: "timed_out", code: "timed_out" };
      const stopped = { ...retained, outcome: "cancelled", code: "cancelled" };
      const onTime = {
        cost: 0,
        basis: "actual",
        evidence: "cost_receipt",
        outcome: "succeeded",
        code: null,
      };
      for (const [name, options, expected] of [
        ["finish first at expiry", { expires: true }, lateTimeout],
        ["finish first, local cancellation", { expires: true, cancel: true }, lateTimeout],
        ["recovery first at expiry", { recover: true }, lateTimeout],
        ["recovery first, local cancellation", { recover: true, cancel: true }, lateTimeout],
        ["finish first, persisted cancellation", { expires: true, stop: true }, stopped],
        ["recovery first, persisted cancellation", { recover: true, stop: true }, stopped],
        ["persisted cancellation before expiry", { stop: true }, stopped],
        ["on time", {}, onTime],
        ["on time, local cancellation", { cancel: true }, onTime],
      ])
        check(`QA-FUQF20B-2: ${name}: caller, sink and audit agree`, async () => {
          const expires = options.expires || options.recover;
          const m = expires ? local : roomy;
          const project = await newProject(),
            first = effects;
          const controller = new AbortController();
          const cancel = () => options.cancel && controller.abort();
          const emitted = [],
            writes = { finish: 0, stop: 0 };
          const observed = Object.create(audit);
          observed.requestStop = (...args) => {
            writes.stop++;
            return audit.requestStop(...args);
          };
          observed.finish = async (id, ...rest) => {
            writes.finish++;
            const finish = () => audit.finish(id, ...rest);
            // Another writer's stop: this executor's own signal does not know about it.
            if (options.stop) await audit.requestStop(id, "cancelled");
            if (!options.recover)
              return behindAuditLock(id, finish, async () => {
                cancel();
                if (expires) await expired(id);
              });
            cancel();
            await expired(id);
            return behindRecovery(id, finish);
          };
          const { value, error } = await outcomeOf(
            executorFor(observed, registry, (r) => emitted.push(r)).execute(
              callFor(project, m),
              controller.signal,
            ),
          );
          const { id } = await only(project);
          const row = await assertSettled(id, project, {
            ...expected,
            cleanup: options.recover ? "unconfirmed" : "succeeded",
          });
          assert.deepEqual(emitted, [row]);
          assert.equal(effects, first + 1);
          assert.deepEqual(writes, { finish: 1, stop: 0 });
          if (expected === onTime) {
            assert.deepEqual(value.output, { text: "مرحبا" });
            assert.equal(row.stopCode, null);
            return;
          }
          assert.equal(value, undefined);
          assert.equal(error?.code, row.code);
          assert.equal(row.stopCode, row.code);
          const deadline = row.startedAtMs + m.timeoutMs;
          const settledAt = Number(
            (
              await pool.query(
                "SELECT recorded_at_ms FROM tool_budget_transitions WHERE execution_id=$1 AND sequence=2",
                [id],
              )
            ).rows[0].recorded_at_ms,
          );
          assert.ok(settledAt >= row.finishedAtMs);
          if (expected === lateTimeout) assert.equal(row.finishedAtMs, deadline);
          // A cancellation has no recorded time of its own: it ends when it is decided.
          else assert.ok(row.finishedAtMs >= (expires ? deadline : row.startedAtMs));
          if (expires) assert.ok(settledAt >= deadline);
        });

      check("QA-FUQF20B-2: a persisted cancellation outlives a later local timeout", async () => {
        const project = await newProject(),
          first = effects;
        const emitted = [];
        localTool = {
          start(_input, context) {
            effects++;
            void audit.requestStop(context.executionId, "cancelled");
            return { result: new Promise(() => undefined), cancel: async () => undefined };
          },
        };
        try {
          const { error } = await outcomeOf(
            executorFor(audit, registry, (r) => emitted.push(r)).execute(callFor(project, local)),
          );
          assert.equal(error?.code, "cancelled");
        } finally {
          localTool = echo;
        }
        const row = await assertSettled((await only(project)).id, project, {
          ...stopped,
          cleanup: "succeeded",
        });
        assert.deepEqual(emitted, [row]);
        assert.equal(effects, first + 1);
      });

      check(
        "ownership, evidence and history are fenced in PostgreSQL for every writer",
        async () => {
          const project = await newProject();
          const { id, ownerId } = await admit(project, local, "in-process", 20000);
          await assert.rejects(audit.markStarted(id, newId()), { code: "timed_out" });
          await assert.rejects(audit.finish(id, "succeeded", null, 0), {
            code: "execution_failed",
          });
          await assert.rejects(
            pool.query("UPDATE tool_cost_reservations SET cost_micros=0 WHERE execution_id=$1", [
              id,
            ]),
            /reservation_not_settled/,
          );
          await audit.markStarted(id, ownerId);
          await assert.rejects(audit.markStarted(id, ownerId), { code: "timed_out" });
          await assert.rejects(
            pool.query("UPDATE tool_executions SET execution_start='not_started' WHERE id=$1", [
              id,
            ]),
            /execution_start_closed/,
          );
          // A caller cannot release started work by claiming that it was free.
          await audit.finish(id, "failed", "execution_failed", 0, { costBasis: "none" });
          await assertSettled(id, project, {
            ...retained,
            outcome: "failed",
            code: "execution_failed",
          });
          for (const [sql, error] of [
            [
              "UPDATE tool_cost_reservations SET cost_micros=0 WHERE execution_id=$1",
              /reservation_already_settled/,
            ],
            [
              "UPDATE tool_budget_transitions SET cost_micros=0 WHERE execution_id=$1",
              /budget_transition_immutable/,
            ],
            [
              "DELETE FROM tool_budget_transitions WHERE execution_id=$1",
              /budget_transition_immutable/,
            ],
            [
              "INSERT INTO tool_budget_transitions SELECT execution_id,3,project_id,kind,previous_micros,cost_micros,cost_basis,evidence,recorded_at_ms FROM tool_budget_transitions WHERE execution_id=$1 AND sequence=2",
              /tool_budget_transitions_shape/,
            ],
          ])
            await assert.rejects(pool.query(sql, [id]), error);

          const remoteProject = await newProject();
          const remote = await admit(remoteProject, plain, "remote", 20000);
          await calls.noteCleanup(remote.id, "unconfirmed");
          await assert.rejects(
            pool.query(
              "UPDATE tool_remote_calls SET cleanup_status='not_required' WHERE execution_id=$1",
              [remote.id],
            ),
            /remote_start_evidence_immutable/,
          );
          await audit.finish(remote.id, "failed", "remote_failed", RESERVED);
          await assertSettled(remote.id, remoteProject, {
            ...retained,
            cleanup: "unconfirmed",
            outcome: "failed",
            code: "remote_failed",
          });
        },
      );

      for (const [name, run] of cases) await t.test(name, run);
    } finally {
      for (const child of children) child.kill("SIGKILL");
      await queue.close();
      await events.close();
      await pool.end();
      await bootstrap.query(`DROP SCHEMA ${namespace} CASCADE`);
      await bootstrap.end();
    }
  }),
);

test(
  "0025 upgrade keeps live reservations and never treats pre-upgrade in-process work as unused",
  { timeout: 60000 },
  counted(async () => {
    const namespace = `settlement_upgrade_${randomUUID().replaceAll("-", "")}`;
    const bootstrap = new Pool({ connectionString: pg.url });
    await bootstrap.query(`CREATE SCHEMA ${namespace}`);
    const pool = new Pool({ connectionString: pg.url, options: `-c search_path=${namespace}` });
    try {
      await migrate(pool, (f) => f < "0025");
      const project = newId(),
        live = newId(),
        terminal = newId(),
        startedAtMs = Date.now();
      for (const id of [live, terminal]) {
        await pool.query(
          `INSERT INTO tool_executions(id,schema_version,project_id,tool_name,tool_version,started_at_ms,outcome,
          cost_micros,cost_basis,admission_owner_id,admission_deadline_at_ms,execution_mode)
          VALUES ($1,1,$2,'settle.local','1.0.0',$3,'running',$4,'reserved',$5,$6,'in-process')`,
          [id, project, startedAtMs, RESERVED, newId(), startedAtMs + 3000],
        );
        await pool.query("INSERT INTO tool_cost_reservations VALUES ($1,$2,$3)", [
          id,
          project,
          RESERVED,
        ]);
      }
      await pool.query(
        "UPDATE tool_executions SET outcome='failed',finished_at_ms=started_at_ms WHERE id=$1",
        [terminal],
      );
      const audit = new PostgresToolAuditRepository(pool, 10 * RESERVED);
      const terminalBefore = (
        await pool.query("SELECT outcome,cost_micros,cost_basis FROM tool_executions WHERE id=$1", [
          terminal,
        ])
      ).rows;
      await migrate(pool, (f) => f >= "0025");
      await until(
        async () => (await audit.recoverAdmissions(100)).some((r) => r.id === live),
        "expired pre-upgrade admission",
      );
      const row = await audit.get(live);
      assert.equal(row.outcome, "timed_out");
      assert.equal(row.costMicros, RESERVED);
      assert.equal(row.costBasis, "reserved");
      assert.equal(row.cleanupStatus, "unconfirmed");
      const entries = (
        await pool.query(
          "SELECT execution_id,sequence,evidence,cost_micros::int AS cost FROM tool_budget_transitions ORDER BY sequence",
        )
      ).rows;
      assert.deepEqual(entries, [
        { execution_id: live, sequence: 1, evidence: "admission_backfill", cost: RESERVED },
        { execution_id: live, sequence: 2, evidence: "effects_unconfirmed", cost: RESERVED },
      ]);
      assert.deepEqual(
        (
          await pool.query(
            "SELECT outcome,cost_micros,cost_basis FROM tool_executions WHERE id=$1",
            [terminal],
          )
        ).rows,
        terminalBefore,
      );
    } finally {
      await pool.end();
      await bootstrap.query(`DROP SCHEMA ${namespace} CASCADE`);
      await bootstrap.end();
    }
  }),
);

test(
  "0025 cutover: undrained old bindings fail closed and an old writer is visible in the ledger",
  { timeout: 60000 },
  counted(async () => {
    const namespace = `settlement_cutover_${randomUUID().replaceAll("-", "")}`;
    const bootstrap = new Pool({ connectionString: pg.url });
    await bootstrap.query(`CREATE SCHEMA ${namespace}`);
    const pool = new Pool({ connectionString: pg.url, options: `-c search_path=${namespace}` });
    const queue = new BullMqJobQueue(redis.url, { lockDurationMs: 2000, stalledIntervalMs: 200 });
    try {
      // 0042 depends only on 0005, 0006 and 0022. The current job repository needs its column.
      const early = (f) => f < "0025" || f.startsWith("0042");
      await migrate(pool, early);
      const schema = {
        type: "object",
        additionalProperties: false,
        required: ["text"],
        properties: { text: { type: "string", maxLength: 64 } },
      };
      const before = {
        schemaVersion: 1,
        id: newId(),
        name: "settle.checked",
        version: "1.0.0",
        description: "Cutover proof",
        inputSchema: schema,
        outputSchema: schema,
        permissions: ["project.read"],
        capabilities: ["audio"],
        estimatedCostMicros: 0,
        maximumCostMicros: RESERVED,
        timeoutMs: 30000,
        mutating: false,
        validationRules: [],
      };
      const remote = { mode: "remote", target: "media" };
      const [previous, upgraded] = [before, { ...before, validationCostMicros: CHARGE }].map(
        (m) => {
          const registry = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
          registry.register(m, remote);
          return registry;
        },
      );
      const { fingerprint } = previous.lookup(before.name, before.version);
      assert.notEqual(upgraded.lookup(before.name, before.version).fingerprint, fingerprint);
      const jobs = new PostgresJobRepository(pool);
      const calls = new PostgresRemoteCallStore(pool);
      const audit = new PostgresToolAuditRepository(pool, 10 * RESERVED);
      const authority = new PostgresToolAuthority(pool, async () => {
        throw new ToolError("invalid_subject");
      });
      let effects = 0;
      const deps = {
        jobs,
        queue,
        supervisor: new RemoteToolSupervisor(
          new RemoteToolConsumer(
            upgraded,
            authority,
            calls,
            audit,
            queue,
            new Map([
              [
                "settle.checked@1.0.0",
                {
                  start(input) {
                    effects++;
                    return {
                      result: Promise.resolve({ output: input, costMicros: 0 }),
                      cancel: async () => undefined,
                    };
                  },
                },
              ],
            ]),
            "media",
          ),
          (code) => new PermanentJobError(code),
          () => new JobCancelledError(),
        ),
        now: () => instant(BigInt(Date.now())),
        newAttemptId: newId,
      };
      const project = newId(),
        caller = newId(),
        input = { text: "cutover" };
      /** Exactly the columns that a coordinator from before 0025 writes. */
      const admitOld = async (mode) => {
        const id = newId(),
          ownerId = newId(),
          startedAtMs = Date.now();
        await pool.query(
          `INSERT INTO tool_executions(id,schema_version,caller_id,project_id,tool_name,tool_version,input_hash,
          started_at_ms,outcome,cost_micros,cost_basis,admission_owner_id,admission_deadline_at_ms,execution_mode)
          VALUES ($1,1,$2,$3,$4,'1.0.0',$5,$6,'running',$7,'reserved',$8,$9,$10)`,
          [
            id,
            caller,
            project,
            before.name,
            contentHash(input),
            startedAtMs,
            RESERVED,
            ownerId,
            startedAtMs + before.timeoutMs,
            mode,
          ],
        );
        await pool.query("INSERT INTO tool_cost_reservations VALUES ($1,$2,$3)", [
          id,
          project,
          RESERVED,
        ]);
        if (mode !== "remote") return id;
        await calls.put({
          executionId: id,
          callerId: caller,
          projectId: project,
          resource: { kind: "project", id: project },
          name: before.name,
          version: before.version,
          fingerprint,
          input,
          inputHash: contentHash(input),
        });
        await audit.attachJob(id, id, ownerId);
        await enqueueJob(deps, {
          id,
          queueName: "tools-media-v1",
          jobType: "tool.execute.v1",
          idempotencyKey: `tool:${id}:${fingerprint}`,
          payload: { schemaVersion: 1, executionId: id },
          subject: { kind: "project", projectId: projectId(project) },
          timeoutMs: before.timeoutMs,
          maxAttempts: 3,
          backoffBaseMs: 50,
        });
        return id;
      };
      const queued = await admitOld("remote"),
        started = await admitOld("remote"),
        abandoned = await admitOld("in-process");
      await pool.query(
        "UPDATE tool_remote_calls SET cleanup_status='unconfirmed' WHERE execution_id=$1",
        [started],
      );
      await migrate(pool, (f) => !early(f));

      for (const id of [queued, started])
        await until(async () => {
          await runNextJob(deps, "tools-media-v1", { modulePath: "fixed", exportName: "fixed" });
          return (await jobs.findById(jobId(id))).status === "Failed";
        }, "undrained job refused");
      assert.equal(effects, 0);
      await new ToolExecutor(
        upgraded,
        authority,
        audit,
        new QueueToolDispatcher(
          jobs,
          { enqueue: (i) => enqueueJob(deps, i), cancel: (i) => cancelJob(deps, i) },
          calls,
          audit,
        ),
      ).recover();
      for (const [id, cost, basis] of [
        [queued, 0, "none"],
        [started, RESERVED, "reserved"],
      ]) {
        const row = await audit.get(id);
        assert.equal(row.outcome, "failed");
        assert.equal(row.code, "remote_binding_mismatch");
        assert.equal(row.costMicros, cost);
        assert.equal(row.costBasis, basis);
      }

      // The ledger check from docs/tool-sdk/adding-a-tool.md.
      const unledgered = async () =>
        (
          await pool.query(
            `SELECT t.execution_id FROM tool_budget_transitions t
            JOIN tool_executions e ON e.id=t.execution_id
            WHERE t.sequence=1 AND e.outcome<>'running' AND NOT EXISTS (
              SELECT 1 FROM tool_budget_transitions s
              WHERE s.execution_id=t.execution_id AND s.sequence=2)`,
          )
        ).rows.map((r) => r.execution_id);
      assert.deepEqual(await unledgered(), []);
      // An old coordinator that was not stopped settles with its own statements after 0025.
      await pool.query(
        "UPDATE tool_executions SET outcome='failed',code='execution_failed',finished_at_ms=started_at_ms,cost_micros=$2,cost_basis='reserved' WHERE id=$1 AND outcome='running'",
        [abandoned, RESERVED],
      );
      await pool.query("UPDATE tool_cost_reservations SET cost_micros=$2 WHERE execution_id=$1", [
        abandoned,
        RESERVED,
      ]);
      assert.deepEqual(await unledgered(), [abandoned]);
      assert.deepEqual(await audit.recoverAdmissions(100), []);
    } finally {
      await queue.close();
      await pool.end();
      await bootstrap.query(`DROP SCHEMA ${namespace} CASCADE`);
      await bootstrap.end();
    }
  }),
);
