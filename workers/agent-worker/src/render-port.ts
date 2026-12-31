import type { Pool } from "pg";
import { instant, type Job, type JobQueue } from "@editagent/domain";
import {
  dropCancelled,
  jobsWithin,
  PostgresJobRepository,
  storeCancellation,
  type RunJobDeps,
  type TransactionSql,
} from "@editagent/job-queue";
import { currentTraceContext } from "@editagent/shared";
import { RenderValidationV1Schema } from "@editagent/schemas";
import {
  AgentError,
  PlanningError,
  newAgentId,
  type AgentRenderPort,
  type AgentRenderRequest,
  assertControlledReplayPermit,
  type ControlledReplayPermit,
} from "@editagent/agent-core";
import { contentHash } from "@editagent/tool-sdk";
import { AttemptBudget, boundedTransaction } from "./bounded-transaction.js";

/** The longest that one cancellation takes: the connection, the queue and the ledger together. It is less
 * than the five seconds that an ending run gives its own cleanup. */
const RENDER_CANCEL_MS = 3000;
const RENDER_CANCEL_LOCK = 231;

/** For the jobs that this worker requests and stops. It never runs one of them. */
export const ledgerJobs = (pool: Pool, queue: JobQueue): RunJobDeps => ({
  jobs: new PostgresJobRepository(pool),
  queue,
  now: () => instant(BigInt(Date.now())),
  newAttemptId: newAgentId,
  supervisor: {
    async run() {
      throw new AgentError("forbidden");
    },
  },
});

/** What every render port of a run reads and stops in the job ledger. How a render is requested, and
 * how its result is read, differs. */
export class LedgerRenderPort {
  constructor(
    protected readonly pool: Pool,
    protected readonly queue: JobQueue,
    private readonly cancelMs = RENDER_CANCEL_MS,
  ) {}
  protected deps(): RunJobDeps {
    return ledgerJobs(this.pool, this.queue);
  }
  protected requestId(receipt: string) {
    return "req_" + receipt.replaceAll("-", "");
  }
  protected async admitted(
    input: AgentRenderRequest,
    db: Pick<TransactionSql, "query"> = this.pool,
  ): Promise<void> {
    const result = await db.query(
      `SELECT r.id FROM agent_runs r JOIN agent_loop_sessions s ON s.run_id=r.id
      WHERE r.id=$1 AND r.project_id=$2 AND r.actor_id=$3 AND r.runtime_driver='controlled-loop-v1'
      AND r.state='Rendering' AND s.render_receipt_id=$4 AND s.render_outcome='running'`,
      [input.runId, input.projectId, input.actorId, input.receiptId],
    );
    if (result.rowCount !== 1 || input.timeline.projectId !== input.projectId)
      throw new AgentError("fenced");
  }
  async reconcile(input: AgentRenderRequest, _signal: AbortSignal) {
    await this.admitted(input);
    const row = (
      await this.pool.query<{ id: string; payload: unknown }>(
        "SELECT id,payload FROM jobs WHERE job_type='render.remotion' AND subject_kind='project' AND subject_id=$1 AND idempotency_key=$2",
        [
          input.projectId,
          `render:${input.projectId}:${input.actorId}:${this.requestId(input.receiptId)}`,
        ],
      )
    ).rows[0];
    if (!row) return null;
    try {
      const payload = row.payload as { compositionId?: unknown; props?: { timeline?: unknown } };
      if (
        payload.compositionId !== "TimelineV1" ||
        contentHash(payload.props?.timeline) !== contentHash(input.timeline.toSnapshot())
      )
        throw new Error();
    } catch {
      throw new PlanningError("RENDER_UNCONFIRMED");
    }
    return { jobId: row.id };
  }
  async cancel(
    runId: string,
    project: string,
    id: string | null,
    generation: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(generation) || generation < 0) throw new AgentError("fenced");
    const budget = new AttemptBudget(this.cancelMs);
    const cancelled = await boundedTransaction(this.pool, budget, (sql) =>
      this.cancelWithin(sql, budget, runId, project, id, generation),
    );
    // The job is cancelled and its row is free. A failure of this leaves only a message behind.
    if (cancelled) await budget.wait(dropCancelled({ queue: this.queue }, cancelled));
  }
  /** Returns the cancelled job to be committed, or null when there is nothing to write. */
  private async cancelWithin(
    sql: TransactionSql,
    budget: AttemptBudget,
    runId: string,
    project: string,
    id: string | null,
    generation: number,
  ): Promise<Job | null> {
    // One worker at a time asks for the cancellation, and the others go on with their work. The lock
    // ends with the transaction. It stops no statement on the run or on the job, unlike a lock of
    // their rows.
    const { rows } = await sql.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended($1,$2)) AS locked",
      [runId, RENDER_CANCEL_LOCK],
    );
    if (!rows[0]!.locked) return null;
    // A render may be accepted before its acknowledgement is persisted. Match
    // the exact durable receipt, actor and project; never enumerate or resubmit.
    // The committed terminal state at this generation is the authority. It is
    // final: a terminal run is never claimed, moved or given a render again, so
    // what is read here still holds during the queue side effect and after it.
    // Completed/failed/cancelled jobs are already settled.
    const bound = await sql.query<{ id: string; status: string }>(
      `SELECT j.id,j.status FROM agent_runs r JOIN agent_loop_sessions s ON s.run_id=r.id
      JOIN jobs j ON j.idempotency_key='render:'||r.project_id::text||':'||r.actor_id::text||':req_'||replace(s.render_receipt_id::text,'-','')
      WHERE r.id=$1 AND r.project_id=$2 AND r.runtime_driver='controlled-loop-v1'
      AND r.state IN ('Cancelled','Failed') AND r.generation=$4
      AND ($3::uuid IS NULL OR j.id=$3) AND (s.render_job_id IS NULL OR s.render_job_id=j.id)
      AND j.subject_kind='project' AND j.subject_id=$2 AND j.job_type='render.remotion'`,
      [runId, project, id, generation],
    );
    if (bound.rowCount === 0 && id !== null) throw new AgentError("not_found");
    if (bound.rowCount !== 1) return null;
    const job = bound.rows[0]!;
    if (["Completed", "Failed", "Cancelled"].includes(job.status)) return null;
    // The signal for a renderer comes first. If the ledger fails after it, the job is still in the list
    // of the cleanup, and the next pass repeats both. The other way around, a job that a renderer has
    // would leave the list without a signal.
    await budget.wait(this.queue.requestCancel(job.id));
    // A renderer may have moved the job meanwhile. The row is locked before it is read again, and until
    // the commit, so its state is not overwritten.
    await sql.query("SELECT id FROM jobs WHERE id=$1 FOR NO KEY UPDATE", [job.id]);
    return storeCancellation({ jobs: jobsWithin(sql), now: this.deps().now }, job.id);
  }
}
/** Isolated runner's existing authenticated API boundary. No model receives a
 * render tool, URL, session, storage key, filter or shell capability. */
export class AuthenticatedTimelineRenderPort extends LedgerRenderPort implements AgentRenderPort {
  private readonly origin: string;
  constructor(
    pool: Pool,
    queue: JobQueue,
    origin: string,
    private readonly headersForActor: (actor: string) => Promise<Readonly<Record<string, string>>>,
    permit: ControlledReplayPermit,
  ) {
    super(pool, queue);
    assertControlledReplayPermit(permit);
    const u = new URL(origin);
    if (
      u.protocol !== "http:" ||
      u.hostname !== "127.0.0.1" ||
      u.pathname !== "/" ||
      u.username ||
      u.password ||
      u.hash ||
      u.search
    )
      throw new AgentError("forbidden");
    this.origin = u.origin;
  }
  private async json(
    actor: string,
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    try {
      const res = await fetch(this.origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(await this.headersForActor(actor)),
          ...currentTraceContext(),
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      });
      if (!res.ok || !res.body) throw new PlanningError("RENDER_FAILED");
      const reader = res.body.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.length;
          if (size > 16384) throw new PlanningError("RENDER_FAILED");
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
      const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      );
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new PlanningError("RENDER_FAILED");
      return value as Record<string, unknown>;
    } catch {
      throw new PlanningError("RENDER_FAILED");
    }
  }
  async start(input: AgentRenderRequest, signal: AbortSignal) {
    await this.admitted(input);
    const value = await this.json(
      input.actorId,
      `/projects/${input.projectId}/timelines/${input.timeline.id}/render`,
      signal,
      {
        stateSha256: contentHash(input.timeline.toSnapshot()),
        requestId: this.requestId(input.receiptId),
      },
    );
    if (typeof value.jobId !== "string") throw new PlanningError("RENDER_FAILED");
    return { jobId: value.jobId };
  }
  async inspect(project: string, id: string, signal: AbortSignal) {
    const row = (
      await this.pool.query<{ actor_id: string }>(
        "SELECT r.actor_id FROM agent_runs r JOIN agent_loop_sessions s ON s.run_id=r.id WHERE r.project_id=$1 AND s.render_job_id=$2 AND r.runtime_driver='controlled-loop-v1'",
        [project, id],
      )
    ).rows[0];
    if (!row) throw new AgentError("not_found");
    const result = await this.json(row.actor_id, `/projects/${project}/exports/${id}`, signal);
    if (result.status === "Failed" || result.status === "Cancelled")
      return { status: "failed" as const };
    if (result.status !== "Completed") return { status: "pending" as const };
    const proof = RenderValidationV1Schema.safeParse(
      await this.json(row.actor_id, `/projects/${project}/exports/${id}/validation`, signal),
    );
    if (!proof.success) throw new PlanningError("OUTPUT_INVALID");
    return { status: "completed" as const, proof: proof.data };
  }
}
