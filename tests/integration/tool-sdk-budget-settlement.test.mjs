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
  { timeout: 240000 },
  async (t) => {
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
      const local = manifest("settle.local", { timeoutMs: 2000 });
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
        beforeStart;
      const registry = new ToolRegistry();
      for (const m of [plain, checked]) registry.register(m, { mode: "remote", target: "media" });
      registry.register(local, {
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
      const remoteImplementation = { start: (...args) => remoteTool.start(...args) };
      const deps = {
        jobs,
        queue,
        supervisor: new RemoteToolSupervisor(
          new RemoteToolConsumer(
            registry,
            authority,
            workerCalls,
            audit,
            queue,
            new Map([
              ["settle.plain@1.0.0", remoteImplementation],
              ["settle.checked@1.0.0", remoteImplementation],
            ]),
            "media",
          ),
          (code) => new PermanentJobError(code),
          () => new JobCancelledError(),
        ),
        now: () => instant(BigInt(Date.now())),
        newAttemptId: newId,
      };
      const executorFor = (repository) =>
        new ToolExecutor(
          registry,
          authority,
          repository,
          new QueueToolDispatcher(
            jobs,
            { enqueue: (i) => enqueueJob(deps, i), cancel: (i) => cancelJob(deps, i) },
            calls,
            repository,
          ),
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
      const outcomeOf = (promise) =>
        promise.then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
      const work = () =>
        runNextJob(deps, "tools-media-v1", { modulePath: "fixed", exportName: "fixed" });
      const consumeUntilSettled = async (outcome) => {
        let done = false;
        void outcome.finally(() => {
          done = true;
        });
        while (!done) {
          await work();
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
          child.once("exit", (_code, signal) => {
            children.delete(child);
            resolve(signal);
          }),
        );
        child.send(config);
        return {
          messages,
          ended,
          reached: (stage) => until(() => messages.find((m) => m.stage === stage), stage),
          kill: async () => {
            child.kill("SIGKILL");
            assert.equal(await ended, "SIGKILL");
          },
        };
      };
      /** Fresh OS coordinators race three in-process ones; the durable state decides, not they. */
      const recoverConcurrently = async (m, inProcess = false) => {
        const fresh = [0, 1].map(() =>
          spawn("tool-coordinator.cjs", { mode: "recover", manifest: m, inProcess }),
        );
        await Promise.all([
          ...fresh.map((c) => c.ended),
          executor.recover(),
          executor.recover(),
          executor.recover(),
        ]);
        await executor.recover();
      };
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

      await t.test(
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

      await t.test(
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
          await recoverConcurrently(plain);
          await assertSettled(id, project, { ...notStarted, outcome: "failed", code: "denied" });
          assert.equal(effects, first);
        },
      );

      await t.test(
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

      await t.test(
        "a stale worker cannot start work after its reservation was released",
        async () => {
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
        },
      );

      for (const [stage, expected] of [
        ["before-start", notStarted],
        ["after-start", retained],
      ])
        await t.test(`worker SIGKILL ${stage}, then revocation before redelivery`, async () => {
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
      await t.test(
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

      await t.test(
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

      await t.test(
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
        await t.test(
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
            await recoverConcurrently(local, true);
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

      await t.test("a coordinator that resumes after its deadline never starts", async () => {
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
      const admit = async (project, m, mode, leaseMs) => {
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
        await audit.reserve(id, project, RESERVED, ownerId);
        if (mode === "remote") {
          const { fingerprint } = registry.lookup(m.name, m.version);
          await calls.put({
            executionId: id,
            callerId: owner,
            projectId: project,
            resource: { kind: "project", id: project },
            name: m.name,
            version: m.version,
            fingerprint,
            input,
            inputHash: contentHash(input),
          });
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

      await t.test("start marker and release are mutually exclusive when they race", async () => {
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

      await t.test("late completion cannot reopen or re-settle a recovered execution", async () => {
        const project = await newProject();
        const { id, ownerId } = await admit(project, local, "in-process", 2000);
        await audit.markStarted(id, ownerId);
        await expired(id);
        await Promise.all([executor.recover(), executor.recover(), executor.recover()]);
        const late = await audit.finish(id, "succeeded", null, 1, { costBasis: "actual" });
        assert.equal(late.outcome, "timed_out");
        await assertSettled(id, project, localRetained);
      });

      await t.test(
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
    } finally {
      for (const child of children) child.kill("SIGKILL");
      await queue.close();
      await events.close();
      await pool.end();
      await bootstrap.query(`DROP SCHEMA ${namespace} CASCADE`);
      await bootstrap.end();
    }
  },
);

test(
  "0025 upgrade keeps live reservations and never treats pre-upgrade in-process work as unused",
  { timeout: 60000 },
  async () => {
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
  },
);
