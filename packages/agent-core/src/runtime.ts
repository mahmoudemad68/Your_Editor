import { instant, projectId, jobId, type JobQueue } from "@editagent/domain";
import { enqueueJob, inStoredTrace, PostgresJobRepository, runNextJob } from "@editagent/job-queue";
import { acceptTraceParent, recordAgentRunUsage, withTraceContext } from "@editagent/shared";
import {
  type MemoryDeviation,
  type RunToolGuard,
  ToolError,
  type ToolCall,
} from "@editagent/tool-sdk";
import {
  AgentError,
  AGENT_QUEUE,
  AGENT_JOB_TYPE,
  AGENT_JOB_TIMEOUT_MS,
  AGENT_RUN_CONCURRENCY,
  checkedRunConcurrency,
} from "./contracts.js";
import type { AgentRenderPort } from "./planning.js";
import {
  ABANDONED_RENDERS,
  PostgresAgentRuns,
  newAgentId,
  type AbandonedRender,
  type RunLease,
} from "./postgres.js";

/** Drives every run of a worker without a planner, and the runs that ask for none. No model, prompt,
 * scripted plan, tool input or executable module is accepted by the production admission API. */
export async function runInfrastructure(
  runs: PostgresAgentRuns,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  const waitingUntil = Date.now() + 6000;
  let lease = await runs.claim(id);
  while (!lease) {
    const terminal = (
      await runs.pool.query<{ state: string }>("SELECT state FROM agent_runs WHERE id=$1", [id])
    ).rows[0]?.state;
    if (terminal === undefined || ["Completed", "Failed", "Cancelled"].includes(terminal)) return;
    signal.throwIfAborted();
    if (Date.now() >= waitingUntil) throw new AgentError("fenced");
    await pause(signal, 100);
    lease = await runs.claim(id);
  }
  const view = await runs.workerView(lease);
  signal.throwIfAborted();
  if (view.state === "Pending") await runs.move(lease, "Observing");
  signal.throwIfAborted();
  if ((await runs.workerView(lease)).state === "Observing") await runs.move(lease, "Planning");
  signal.throwIfAborted();
  if ((await runs.workerView(lease)).state === "Planning")
    await runs.move(lease, "Failed", "PLANNER_NOT_CONFIGURED");
  else await runs.move(lease, "Failed", "EXECUTION_UNCONFIRMED");
}
/** What runs the calls of an agent run. A bare ToolExecutor does not fit: it needs the creativity
 * level of each call, and only the guard knows the level of the run. */
type RunExecutor = Pick<RunToolGuard, "executeWithIdentity">;
/** Shared guarded primitive for controlled ToolExecutor conformance harnesses.
 * The agent loop passes a RunToolGuard, never a bare ToolExecutor.
 * Only registered timeline proposals are supported; no arbitrary external effects.
 * A started intent without an atomic checkpoint is never executed a second time. */
export async function executeAgentTool(
  runs: PostgresAgentRuns,
  lease: RunLease,
  executor: RunExecutor,
  call: ToolCall,
  signal: AbortSignal,
  recoverConfirmedRejection = false,
  /** Where a committed step leaves the remembered style of the project (US-409). */
  onDeviations?: (deviations: readonly MemoryDeviation[]) => void,
  /** Why the ledger did not save a proposal of the tool. */
  onUnsaved?: (code: string) => void,
): Promise<boolean> {
  const run = await runs.workerView(lease);
  if (
    call.projectId !== run.projectId ||
    call.callerId !== (await runs.workerActor(lease)) ||
    call.resource.kind !== "timeline" ||
    call.resource.id !== run.source?.timelineId
  )
    throw new AgentError("invalid_input");
  signal.throwIfAborted();
  const step = await runs.beginStep(lease, call.name, call.version, call.input);
  if (!step) return false;
  const abort = new AbortController();
  const timer = setInterval(() => {
    void runs.renew(lease).catch(() => abort.abort());
  }, 250);
  try {
    await runs.renew(lease);
    signal.throwIfAborted();
    const result = await executor.executeWithIdentity(
      step.receiptId,
      call,
      AbortSignal.any([signal, abort.signal]),
    );
    signal.throwIfAborted();
    const unsaved = await runs.finishStep(lease, step, {
      output: result.output,
      commands: result.commands,
      durationMs: result.record.durationMs ?? 0,
      costMicros: result.record.costMicros,
    });
    if (unsaved) {
      onUnsaved?.(unsaved);
      return false;
    }
    if (result.warnings.length) onDeviations?.(result.warnings);
    return true;
  } catch (error) {
    if (error instanceof ToolError) {
      if (recoverConfirmedRejection && (await runs.rejectToolAndContinue(lease))) return false;
      if (recoverConfirmedRejection) await runs.failTool(lease);
      else await runs.failTool(lease).catch(() => undefined);
      return false;
    }
    throw error;
  } finally {
    clearInterval(timer);
  }
}

/** US-409: a style decision of the run. It is audited like a step but is no entry of the step ledger,
 * which holds timeline commands only. A repeated decision changes nothing, so a resumed run may
 * record it again. A refusal, such as `memory_conflict`, is returned: the finished edit does not
 * depend on it. Every other error stops the run. */
export async function recordStyleDecision(
  executor: RunExecutor,
  call: ToolCall,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    await executor.executeWithIdentity(newAgentId(), call, signal);
    return null;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ToolError) return error.code;
    throw error;
  }
}

/** Cancels the render of an ended run. It checks the generation and the state of the run itself, ends
 * within a limit of its own, and returns at once when another worker is at the same render. Both
 * compositions of the agent worker pass one; a consumer without it leaves such renders alone. */
export type RenderCleanup = Pick<AgentRenderPort, "cancel">;
const RENDER_CLEANUP_MS = 1000;

/** Reuses US-129 job admission/retry/lease handling. PG pending rows are the
 * durable outbox: Redis unavailability never loses an accepted AgentRun. */
export async function publishAgentRun(
  runs: PostgresAgentRuns,
  queue: JobQueue,
  id: string,
): Promise<void> {
  const row = (
    await runs.pool.query<{
      project_id: string;
      correlation_id: string;
      trace_parent: string | null;
    }>(
      "SELECT project_id,correlation_id,trace_parent FROM agent_runs WHERE id=$1 AND state NOT IN ('Completed','Failed','Cancelled')",
      [id],
    )
  ).rows[0];
  if (!row) return;
  const jobs = new PostgresJobRepository(runs.pool);
  // A delivery published by an earlier release keeps the timeout it was stored with.
  const published = await jobs.findById(jobId(id));
  const input = {
    id,
    queueName: AGENT_QUEUE,
    jobType: AGENT_JOB_TYPE,
    idempotencyKey: `agent.run.v1.${id}`,
    payload: { runId: id, correlationId: row.correlation_id },
    subject: { kind: "project" as const, projectId: projectId(row.project_id) },
    timeoutMs: published?.timeoutMs ?? AGENT_JOB_TIMEOUT_MS,
    maxAttempts: 3,
    backoffBaseMs: 400,
  };
  const deps = {
    jobs,
    queue,
    now: () => instant(BigInt(Date.now())),
    newAttemptId: newAgentId,
    supervisor: {
      async run() {
        throw new AgentError("invalid_input");
      },
    },
  };
  // The request that admitted the run is long over. Its trace is continued from the run row.
  await withTraceContext(acceptTraceParent(row.trace_parent), () => enqueueJob(deps, input));
  const stored = await jobs.findById(jobId(id));
  if (stored?.status === "Running" || stored?.status === "Retrying")
    await inStoredTrace(jobs, jobId(id), () => queue.enqueue({ ...input, id: jobId(id) }));
}
export async function consumeAgentRuns(
  runs: PostgresAgentRuns,
  queue: JobQueue,
  signal: AbortSignal,
  onError: () => void,
  render?: RenderCleanup,
): Promise<void> {
  return consumeRuns(runs, queue, signal, onError, runInfrastructure, undefined, render);
}
/** The composition with a permit: an isolated qualification, or a worker whose operator turned a
 * planner on. No admission payload chooses a driver. */
export async function consumeControlledAgentRuns(
  runs: PostgresAgentRuns,
  queue: JobQueue,
  signal: AbortSignal,
  onError: () => void,
  driver: (runs: PostgresAgentRuns, id: string, signal: AbortSignal) => Promise<void>,
  concurrency?: number,
  render?: RenderCleanup,
): Promise<void> {
  runs.loopProfile();
  return consumeRuns(runs, queue, signal, onError, driver, concurrency, render);
}
/** Observational: a failed read costs one sample and never the run. */
async function recordFinishedRun(runs: PostgresAgentRuns, id: string): Promise<void> {
  try {
    const usage = await runs.finishedUsage(id);
    if (usage) recordAgentRunUsage(usage);
  } catch {
    /* The ledger still has the receipts. */
  }
}
/** One publisher, one cleanup and `concurrency` deliveries side by side. A run can wait 15 minutes for
 * its render, and the 120-second deadline of a queued run passes meanwhile. The cleanup waits for the
 * queue, so the publisher, which settles expired runs, must not wait for the cleanup. */
async function consumeRuns(
  runs: PostgresAgentRuns,
  queue: JobQueue,
  signal: AbortSignal,
  onError: () => void,
  driver: (runs: PostgresAgentRuns, id: string, signal: AbortSignal) => Promise<void>,
  concurrency = AGENT_RUN_CONCURRENCY,
  render?: RenderCleanup,
): Promise<void> {
  checkedRunConcurrency(concurrency, runs.pool.options.max, render !== undefined);
  const jobs = new PostgresJobRepository(runs.pool);
  const publish = async () => {
    for (const id of await runs.unheldIds()) {
      if (signal.aborted) return;
      await runs.settleUndeliverable(id);
    }
    for (const id of await runs.deliverableIds()) {
      if (signal.aborted) return;
      await publishAgentRun(runs, queue, id);
    }
  };
  // A run that was cancelled or expired after its worker was lost has nobody else for this. A render
  // that fails here does not hold up the ones behind it: the next pass goes on after it, and it has its
  // turn again when the end of the list is reached.
  let last: AbandonedRender | null = null;
  const clean = async (port: RenderCleanup) => {
    const abandoned = await runs.abandonedRenders(last);
    for (const next of abandoned) {
      if (signal.aborted) return;
      last = next;
      await port.cancel(next.runId, next.projectId, null, next.generation);
    }
    if (abandoned.length < ABANDONED_RENDERS) last = null;
  };
  const deliver = () =>
    runNextJob(
      {
        jobs,
        queue,
        now: () => instant(BigInt(Date.now())),
        newAttemptId: newAgentId,
        supervisor: {
          async run(envelope, _handler, jobSignal) {
            if (
              envelope.jobType !== AGENT_JOB_TYPE ||
              envelope.payload.runId !== envelope.jobId ||
              envelope.subject.kind !== "project"
            )
              throw new AgentError("invalid_input");
            try {
              await driver(runs, envelope.jobId, AbortSignal.any([signal, jobSignal]));
            } catch {
              if (jobSignal.aborted) throw jobSignal.reason;
              throw new Error("agent_runtime_failed");
            }
            await recordFinishedRun(runs, envelope.jobId);
          },
        },
      },
      AGENT_QUEUE,
      { modulePath: "infrastructure-only", exportName: "runInfrastructure" },
    );
  const repeat = async (work: () => Promise<"idle" | "done" | void>, idleMs = 200) => {
    while (!signal.aborted) {
      try {
        if ((await work()) !== "done") await pause(signal, idleMs);
      } catch {
        if (!signal.aborted) {
          onError();
          await pause(signal, 500);
        }
      }
    }
  };
  await Promise.all([
    repeat(publish),
    ...(render ? [repeat(() => clean(render), RENDER_CLEANUP_MS)] : []),
    ...Array.from({ length: concurrency }, () => repeat(deliver)),
  ]);
}
function pause(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}
