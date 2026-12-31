/** What is left after a worker or the API was killed, or a lease ran out. Most of the time goes to the
 * real 5-second lease of a run and the 30-second lock of its job. */
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import {
  runInfrastructure,
  replayAgentCommands,
  type AgentRunView,
  type AgentExport,
  type AuditPage,
} from "@editagent/agent-core";
import { Timeline } from "@editagent/domain";
import {
  ToolExecutor,
  ToolRegistry,
  registerEditingTools,
  PostgresToolAuthority,
  PostgresToolAuditRepository,
  type ToolCall,
} from "@editagent/tool-sdk";
import { issueSessionAccess } from "./fixtures/access-session.js";
import { agentRunsTest, sleep, until } from "./fixtures/agent-runs-harness.test.js";

agentRunsTest(
  "US303/306 crash recovery with real PostgreSQL, BullMQ, ToolExecutor and authenticated audit",
  13,
  async (
    t,
    { url, redis, pool, runs, owner, foreign, clock, tokens, sessions, children, fixture, headers },
  ) => {
    const child = (id: string, mode: string) => {
      const proc = fork(path.join(__dirname, "fixtures/agent-run-child.test.js"), [], {
        env: { ...process.env, DATABASE_URL: url.href, AGENT_TEST_RUN: id, AGENT_TEST_MODE: mode },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      children.add(proc);
      return proc;
    };
    const message = (proc: ChildProcess, phase: string): Promise<void> =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(() => done(new Error("test child deadline")), 12000);
        const receive = (data: unknown) => {
          const found = data as { phase?: string };
          if (found.phase === phase) done();
          else if (found.phase === "test_driver_failed") done(new Error("test driver failed"));
        };
        const exited = () => done(new Error("test child exited before checkpoint"));
        const done = (error?: Error) => {
          clearTimeout(timeout);
          proc.removeListener("message", receive);
          proc.removeListener("exit", exited);
          if (error) reject(error);
          else resolve();
        };
        proc.on("message", receive);
        proc.once("exit", exited);
      });
    await t.test(
      "SIGKILL after atomic checkpoint resumes without repeating completed ToolExecutor effects; export replays commands",
      async () => {
        const f = await fixture(),
          run = await f.start();
        const first = child(run.id, "checkpoint");
        await message(first, "checkpoint");
        first.kill("SIGKILL");
        await once(first, "exit");
        const one = await runs.get(owner, f.project, run.id);
        assert.equal(one.checkpoint, 1);
        const receipt = (
          await pool.query("SELECT receipt_id FROM agent_steps WHERE run_id=$1 ORDER BY ordinal", [
            run.id,
          ])
        ).rows[0].receipt_id;
        await sleep(5100);
        const restarted = child(run.id, "complete");
        await message(restarted, "completed");
        await once(restarted, "exit");
        const done = await runs.get(owner, f.project, run.id);
        assert.equal(done.state, "Completed");
        assert.equal(done.checkpoint, 2);
        assert.equal(
          (await pool.query("SELECT id FROM tool_executions WHERE project_id=$1", [f.project]))
            .rowCount,
          2,
        );
        assert.equal(
          (await pool.query("SELECT id FROM tool_executions WHERE id=$1", [receipt])).rowCount,
          1,
        );
        assert.equal(
          (
            await pool.query("SELECT * FROM agent_steps WHERE run_id=$1 AND outcome='succeeded'", [
              run.id,
            ])
          ).rowCount,
          2,
        );
        const pages: AgentExport[] = [];
        let cursor: string | undefined;
        do {
          const page = await runs.export(owner, f.project, run.id, cursor, 3);
          pages.push(page);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        const replay = replayAgentCommands(f.snapshot, pages);
        const actual = (
          await pool.query("SELECT snapshot FROM editing_timelines WHERE id=$1", [f.id])
        ).rows[0].snapshot;
        assert.deepEqual(replay.toSnapshot(), actual);
        assert.ok(!JSON.stringify(pages).includes("fixture.mp4"));
        assert.ok(!JSON.stringify(pages).includes("password"));
        assert.ok(!JSON.stringify(pages).includes("private bearer"));
      },
    );
    await t.test(
      "SIGKILL after ToolExecutor result but before checkpoint fails closed without publishing or repeating",
      async () => {
        const f = await fixture(),
          run = await f.start(),
          first = child(run.id, "unconfirmed");
        await message(first, "admitted_without_checkpoint");
        first.kill("SIGKILL");
        await once(first, "exit");
        await sleep(5100);
        const next = child(run.id, "complete");
        await message(next, "failed");
        await once(next, "exit");
        assert.equal(
          (await pool.query("SELECT id FROM tool_executions WHERE project_id=$1", [f.project]))
            .rowCount,
          1,
        );
        assert.equal(
          (await runs.get(owner, f.project, run.id)).stopReason,
          "EXECUTION_UNCONFIRMED",
        );
        assert.equal(
          (await pool.query("SELECT snapshot FROM editing_timelines WHERE id=$1", [f.id])).rows[0]
            .snapshot.tracks[0].clips[0].inPoint,
          "0",
        );
        assert.equal(
          (await pool.query("SELECT * FROM agent_steps WHERE run_id=$1", [run.id])).rowCount,
          1,
        );
      },
    );
    await t.test(
      "a lease expiring inside a blocked effect transaction rolls back both Timeline and checkpoint",
      async () => {
        const f = await fixture(),
          run = await f.start(),
          lease = await runs.claim(run.id);
        assert.ok(lease);
        await runs.move(lease, "Observing");
        await runs.move(lease, "Planning");
        await runs.move(lease, "Executing");
        const authority = new PostgresToolAuthority(pool, async (project, id) =>
          Timeline.restore(
            (
              await pool.query(
                "SELECT snapshot FROM editing_timelines WHERE id=$1 AND project_id=$2",
                [id, project],
              )
            ).rows[0].snapshot,
          ),
        );
        const executor = new ToolExecutor(
          registerEditingTools(new ToolRegistry(), authority),
          authority,
          new PostgresToolAuditRepository(pool, 1_000_000),
        );
        const call: ToolCall = {
          name: "editing.trim-video",
          version: "1.0.0",
          callerId: owner,
          projectId: f.project,
          resource: { kind: "timeline", id: f.id },
          input: { clipId: f.clip, startUs: "200000", endUs: "1800000" },
        };
        const intent = await runs.beginStep(lease, call.name, call.version, call.input);
        assert.ok(intent);
        const result = await executor.executeWithIdentity(intent.receiptId, call, "balanced");
        await pool.query(
          `CREATE FUNCTION agent_test_slow_effect() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${f.id}'::uuid THEN PERFORM pg_sleep(5.2); END IF; RETURN NEW; END; $$; CREATE TRIGGER agent_test_slow_effect BEFORE UPDATE ON editing_timelines FOR EACH ROW EXECUTE FUNCTION agent_test_slow_effect()`,
        );
        try {
          await assert.rejects(
            runs.finishStep(lease, intent, {
              output: result.output,
              commands: result.commands,
              durationMs: result.record.durationMs!,
              costMicros: result.record.costMicros,
            }),
            (error: unknown) => (error as { code?: string }).code === "23514",
          );
        } finally {
          await pool.query(
            "DROP TRIGGER agent_test_slow_effect ON editing_timelines; DROP FUNCTION agent_test_slow_effect()",
          );
        }
        assert.equal((await runs.get(owner, f.project, run.id)).checkpoint, 0);
        assert.equal(
          (await pool.query("SELECT state_sha256 FROM editing_timelines WHERE id=$1", [f.id]))
            .rows[0].state_sha256,
          f.hash,
        );
      },
    );
    await t.test(
      "actual agent-worker SIGKILL, readiness and broker redelivery preserve committed states",
      async () => {
        const f = await fixture(),
          run = await f.start(),
          blocker = await pool.connect();
        const lock = 20_760_000 + process.pid;
        const startWorker = () => {
          const proc = fork(
            path.resolve(__dirname, "../../../workers/agent-worker/dist/index.js"),
            [],
            {
              env: { ...process.env, DATABASE_URL: url.href, REDIS_URL: redis.href },
              stdio: ["ignore", "ignore", "ignore", "ipc"],
            },
          );
          children.add(proc);
          return proc;
        };
        let first: ChildProcess | undefined, second: ChildProcess | undefined;
        try {
          await blocker.query("SELECT pg_advisory_lock($1::bigint)", [lock]);
          await pool.query(
            `CREATE FUNCTION agent_test_checkpoint_pause() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id='${run.id}'::uuid AND NEW.state='Planning' THEN PERFORM pg_advisory_xact_lock(${lock}::bigint); END IF; RETURN NEW; END; $$; CREATE TRIGGER agent_test_checkpoint_pause BEFORE UPDATE ON agent_runs FOR EACH ROW EXECUTE FUNCTION agent_test_checkpoint_pause()`,
          );
          first = startWorker();
          await until(async () => {
            try {
              return (await fetch("http://127.0.0.1:3200/ready")).ok;
            } catch {
              return false;
            }
          }, 10_000);
          await until(
            async () =>
              (await pool.query("SELECT state FROM agent_runs WHERE id=$1", [run.id])).rows[0]
                .state === "Observing",
          );
          first.kill("SIGKILL");
          await once(first, "exit");
          await blocker.query("SELECT pg_advisory_unlock($1::bigint)", [lock]);
          await pool.query(
            "DROP TRIGGER agent_test_checkpoint_pause ON agent_runs; DROP FUNCTION agent_test_checkpoint_pause()",
          );
          second = startWorker();
          await until(
            async () =>
              (await pool.query("SELECT state,stop_reason FROM agent_runs WHERE id=$1", [run.id]))
                .rows[0].stop_reason === "PLANNER_NOT_CONFIGURED",
            45_000,
          );
          const events = await runs.events(owner, f.project, run.id);
          assert.equal(
            events.filter((e) => e.kind === "transition" && e.state === "Observing").length,
            1,
          );
          await until(
            async () =>
              (await pool.query("SELECT status FROM jobs WHERE id=$1", [run.id])).rows[0]
                ?.status === "Completed",
          );
          assert.ok(
            (await pool.query("SELECT id FROM job_attempts WHERE job_id=$1", [run.id])).rows
              .length >= 2,
          );
        } finally {
          await blocker.query("SELECT pg_advisory_unlock($1::bigint)", [lock]);
          blocker.release();
          await pool.query(
            "DROP TRIGGER IF EXISTS agent_test_checkpoint_pause ON agent_runs; DROP FUNCTION IF EXISTS agent_test_checkpoint_pause()",
          );
          for (const proc of [first, second])
            if (proc && proc.exitCode === null && proc.signalCode === null) {
              const exit = once(proc, "exit");
              proc.kill("SIGKILL");
              await exit;
            }
        }
      },
    );
    await t.test(
      "actual API SIGKILL/restart preserves authenticated audit cursors and SSE replay anchors",
      async () => {
        const f = await fixture(),
          run = await f.start();
        await runInfrastructure(runs, run.id, new AbortController().signal);
        const reserve = createServer();
        await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
        const port = (reserve.address() as { port: number }).port;
        await new Promise<void>((resolve) => reserve.close(() => resolve()));
        const base = `http://127.0.0.1:${port}`,
          route = `/projects/${f.project}/agent-runs/${run.id}`;
        const bearer = {
          authorization: `Bearer ${(await issueSessionAccess(tokens, sessions, owner, clock.now)).token}`,
        };
        const startApi = () => {
          const endpoint = process.env.S3_ENDPOINT ?? "http://127.0.0.1:9000";
          const proc = fork(path.join(__dirname, "main.js"), [], {
            env: {
              ...process.env,
              DATABASE_URL: url.href,
              REDIS_URL: redis.href,
              HOST: "127.0.0.1",
              PORT: String(port),
              AUTH_JWT_SECRET: "agent-integration-document-signing-key-32chars",
              EDITAGENT_RUNTIME: "development",
              AUTH_COOKIE_SECURE: "true",
              S3_ENDPOINT: endpoint,
              S3_PUBLIC_ENDPOINT: process.env.S3_PUBLIC_ENDPOINT ?? endpoint,
              S3_BUCKET: process.env.S3_BUCKET ?? "editagent",
              S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID ?? "editagent",
              S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY ?? "editagent-dev-secret",
              S3_REGION: process.env.S3_REGION ?? "us-east-1",
            },
            stdio: ["ignore", "ignore", "ignore", "ipc"],
          });
          children.add(proc);
          return proc;
        };
        const ready = () =>
          until(async () => {
            try {
              const response = await fetch(`${base}/ready`, { signal: AbortSignal.timeout(250) });
              await response.arrayBuffer();
              return response.ok;
            } catch {
              return false;
            }
          }, 10_000);
        let first: ChildProcess | undefined, second: ChildProcess | undefined;
        try {
          first = startApi();
          await ready();
          const initial = await fetch(base + route + "/audit?limit=2", { headers: bearer });
          assert.equal(initial.status, 200);
          const before = (await initial.json()) as AuditPage;
          assert.ok(before.nextCursor);
          const anchor = before.events.at(-1)!;
          first.kill("SIGKILL");
          await once(first, "exit");
          second = startApi();
          await ready();
          const status = await fetch(base + route, { headers: bearer });
          assert.equal(status.status, 200);
          assert.equal(
            ((await status.json()) as AgentRunView).stopReason,
            "PLANNER_NOT_CONFIGURED",
          );
          const history = await fetch(
            base + route + `/audit?cursor=${encodeURIComponent(before.nextCursor)}`,
            { headers: bearer },
          );
          assert.equal(history.status, 200);
          const after = (await history.json()) as AuditPage;
          assert.equal(after.throughSequence, before.throughSequence);
          assert.equal(after.events[0]!.sequence, anchor.sequence + 1);
          const stop = new AbortController(),
            stream = await fetch(base + route + "/events", {
              headers: { ...bearer, "last-event-id": `${anchor.sequence}.${anchor.id}` },
              signal: stop.signal,
            });
          assert.equal(stream.status, 200);
          const reader = stream.body!.getReader(),
            decoder = new TextDecoder();
          let replay = "";
          await until(async () => {
            replay += decoder.decode((await reader.read()).value);
            return replay.includes("event: agent-step");
          });
          assert.ok(replay.includes(`id: ${after.events[0]!.sequence}.${after.events[0]!.id}`));
          assert.ok(!replay.includes(`id: ${anchor.sequence}.${anchor.id}`));
          stop.abort();
          await reader.cancel().catch(() => undefined);
          assert.equal(
            (await fetch(base + route + "/audit", { headers: await headers(foreign) })).status,
            404,
          );
        } finally {
          for (const proc of [first, second])
            if (proc && proc.exitCode === null && proc.signalCode === null) {
              const exited = once(proc, "exit");
              proc.kill("SIGKILL");
              await exited;
            }
        }
      },
    );
  },
);
