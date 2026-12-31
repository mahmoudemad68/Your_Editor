import { type Pool, type PoolClient } from "pg";
import { isDefaultFont, type Timeline } from "@editagent/domain";
import { ToolError, safeErrorCode, checkedId } from "../validation.js";
import {
  type ExecutionRecord,
  type ExecutionOutcome,
  type ToolAuditRepository,
  type ToolAuthority,
  type AuthorityRequest,
  type CleanupStatus,
  type CostBasis,
  type AuditSettlement,
  type AdmissionLease,
  type AdmissionPolicy,
} from "../executor.js";
import { type ToolPermission } from "../registry.js";
import { REVIEWED_TRUST_LEVELS } from "./asset-search.js";

interface Row {
  id: string;
  schema_version: 1;
  caller_id: string | null;
  project_id: string | null;
  tool_name: string | null;
  tool_version: string | null;
  input_hash: string | null;
  started_at_ms: string;
  finished_at_ms: string | null;
  outcome: ExecutionOutcome;
  code: string | null;
  cost_micros: string;
  job_id: string | null;
  cleanup_status: CleanupStatus;
  cleanup_code: "cleanup_unconfirmed" | null;
  stop_code: "cancelled" | "timed_out" | null;
  cost_basis: CostBasis;
}
/** Why a reservation was settled as it was. The first three prove that nothing ran. */
type SettlementEvidence =
  | "remote_not_admitted"
  | "remote_not_started"
  | "in_process_not_started"
  | "validation_receipt"
  | "cost_receipt"
  | "effects_unconfirmed";
/** Settlement facts read together under the audit row lock, with one database clock sample. */
interface SettlementState {
  readonly held: number;
  readonly rejectionCost: number | null;
  readonly evidence: Exclude<SettlementEvidence, "cost_receipt" | "effects_unconfirmed"> | null;
  readonly inProcess: boolean;
  readonly stopCode: "cancelled" | "timed_out" | null;
  readonly deadlineAtMs: number;
  readonly nowMs: number;
}
/** The stop that ends an in-process execution, or null when the requested outcome stands. A
 * persisted stop wins, then the deadline. The caller's clock and its own signal decide nothing.
 * A timeout ended at the deadline; no other stop has a recorded time, so it ends when decided. */
function stopFor(
  s: SettlementState,
  outcome: ExecutionOutcome,
): { code: "cancelled" | "timed_out"; atMs: number } | null {
  if (!s.inProcess) return null;
  let code = s.stopCode;
  if (outcome === "succeeded") code ??= s.nowMs >= s.deadlineAtMs ? "timed_out" : null;
  else if (outcome === "cancelled" || outcome === "timed_out") code ??= outcome;
  else return null;
  return code && { code, atMs: code === "timed_out" ? Math.min(s.nowMs, s.deadlineAtMs) : s.nowMs };
}
function record(r: Row): ExecutionRecord {
  return {
    schemaVersion: r.schema_version,
    id: r.id,
    callerId: r.caller_id,
    projectId: r.project_id,
    toolName: r.tool_name,
    toolVersion: r.tool_version,
    inputHash: r.input_hash,
    startedAtMs: Number(r.started_at_ms),
    finishedAtMs: r.finished_at_ms === null ? null : Number(r.finished_at_ms),
    durationMs:
      r.finished_at_ms === null ? null : Number(r.finished_at_ms) - Number(r.started_at_ms),
    outcome: r.outcome,
    code: r.code,
    costMicros: Number(r.cost_micros),
    jobId: r.job_id,
    cleanupStatus: r.cleanup_status,
    cleanupCode: r.cleanup_code,
    stopCode: r.stop_code,
    costBasis: r.cost_basis,
  };
}
export class PostgresToolAuditRepository implements ToolAuditRepository {
  constructor(
    private readonly pool: Pool,
    private readonly projectCostLimitMicros: number,
  ) {
    if (!Number.isSafeInteger(projectCostLimitMicros) || projectCostLimitMicros < 0)
      throw new ToolError("invalid_budget");
  }
  async begin(r: ExecutionRecord, admission?: AdmissionLease): Promise<void> {
    if (admission) {
      checkedId(admission.ownerId);
      if (
        !Number.isSafeInteger(admission.deadlineAtMs) ||
        admission.deadlineAtMs <= r.startedAtMs ||
        !["remote", "in-process", "unknown"].includes(admission.mode)
      )
        throw new ToolError("invalid_call");
    }
    await this.pool.query(
      `INSERT INTO tool_executions (id,schema_version,caller_id,project_id,tool_name,tool_version,input_hash,started_at_ms,outcome,admission_owner_id,admission_deadline_at_ms,execution_mode,execution_start) VALUES ($1,1,$2,$3,$4,$5,$6,$7,'running',$8,$9,$10,$11)`,
      [
        r.id,
        r.callerId,
        r.projectId,
        r.toolName,
        r.toolVersion,
        r.inputHash,
        r.startedAtMs,
        admission?.ownerId ?? null,
        // Legacy callers without a lease may use the manifest's maximum ten minutes.
        admission?.deadlineAtMs ?? r.startedAtMs + 600000,
        admission?.mode ?? "unknown",
        // Only an owner that will commit markStarted may claim that nothing has run yet.
        admission?.mode === "in-process" ? "not_started" : "unknown",
      ],
    );
  }
  async reserve(id: string, projectId: string, cost: number, ownerId?: string): Promise<void> {
    if (!Number.isSafeInteger(cost) || cost < 0) throw new ToolError("invalid_cost");
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [projectId]);
      // Lock admission before any budget mutation. Recovery/late reserve are mutually fenced.
      const admission = await c.query(
        `SELECT id FROM tool_executions WHERE id=$1 AND project_id=$2 AND outcome='running'
        AND stop_code IS NULL AND admission_deadline_at_ms > (extract(epoch FROM clock_timestamp())*1000)::bigint
        AND (admission_owner_id IS NULL OR admission_owner_id=$3::uuid) FOR UPDATE`,
        [id, projectId, ownerId ?? null],
      );
      if (admission.rowCount !== 1) throw new ToolError("timed_out");
      const r = await c.query<{ total: string }>(
        "SELECT COALESCE(sum(cost_micros),0)::text AS total FROM tool_cost_reservations WHERE project_id=$1",
        [projectId],
      );
      if (BigInt(r.rows[0]!.total) + BigInt(cost) > BigInt(this.projectCostLimitMicros))
        throw new ToolError("budget_exceeded");
      await c.query("INSERT INTO tool_cost_reservations VALUES ($1,$2,$3)", [id, projectId, cost]);
      await c.query(
        "UPDATE tool_executions SET cost_micros=$2,cost_basis='reserved' WHERE id=$1 AND outcome='running'",
        [id, cost],
      );
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async markStarted(id: string, ownerId: string): Promise<void> {
    checkedId(ownerId);
    const r = await this.pool.query(
      `UPDATE tool_executions SET execution_start='started' WHERE id=$1 AND outcome='running'
      AND execution_mode='in-process' AND execution_start='not_started' AND stop_code IS NULL
      AND admission_owner_id=$2::uuid
      AND admission_deadline_at_ms > (extract(epoch FROM clock_timestamp())*1000)::bigint`,
      [id, ownerId],
    );
    if (r.rowCount !== 1) throw new ToolError("timed_out");
  }
  async finish(
    id: string,
    outcome: Exclude<ExecutionOutcome, "running">,
    code: string | null,
    cost: number,
    settlement: AuditSettlement = {},
  ): Promise<ExecutionRecord> {
    code = code === null ? null : safeErrorCode(code);
    let at = settlement.finishedAtMs ?? Date.now();
    if (!Number.isSafeInteger(cost) || cost < 0 || !Number.isSafeInteger(at) || at < 0)
      throw new ToolError("invalid_cost");
    const cleanup = settlement.cleanupStatus ?? "not_required";
    let basis: CostBasis =
      settlement.costBasis ?? (outcome === "succeeded" ? "actual" : cost ? "reserved" : "none");
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      // Both start markers take this audit lock and require a running audit. Evidence read under
      // it therefore stays true once this transaction makes the audit terminal.
      await c.query("SELECT id FROM tool_executions WHERE id=$1 FOR UPDATE", [id]);
      const found = await this.settlementEvidence(c, id);
      const stop = found && stopFor(found, outcome);
      if (stop) {
        // A success may have waited here past the admission deadline, or behind a stop. Recovery
        // could have settled the same row, so the result must not depend on which came first.
        if (outcome === "succeeded") {
          cost = 0;
          basis = "none";
        }
        outcome = code = stop.code;
        at = stop.atMs;
      }
      let evidence: SettlementEvidence =
        basis === "actual" ? "cost_receipt" : "effects_unconfirmed";
      if (found?.evidence && found.evidence !== "validation_receipt") {
        if (outcome === "succeeded")
          throw new ToolError(
            found.evidence === "in_process_not_started" ? "execution_failed" : "remote_missing",
          );
        evidence = found.evidence;
        cost = 0;
        basis = "none";
      } else if (basis !== "actual" && found && found.held > 0) {
        // The receipt explains one outcome only. A timeout, cancellation, denial or binding
        // failure that ends the same execution keeps the reservation.
        if (
          found.evidence === "validation_receipt" &&
          found.rejectionCost !== null &&
          outcome === "failed" &&
          code === "invalid_input"
        ) {
          evidence = "validation_receipt";
          cost = found.rejectionCost;
          basis = "validation";
        } else {
          // Never accept a smaller failure cost on the caller's word.
          cost = found.held;
          basis = "reserved";
        }
      }
      const r = await c.query<Row>(
        "UPDATE tool_executions SET outcome=$2,code=$3,stop_code=COALESCE(stop_code,$8),cost_micros=$4,finished_at_ms=GREATEST(started_at_ms,$5),cleanup_status=CASE WHEN cleanup_status='failed' THEN cleanup_status WHEN job_id IS NOT NULL THEN COALESCE((SELECT r.cleanup_status FROM tool_remote_calls r WHERE r.execution_id=tool_executions.id),'unconfirmed') ELSE $6 END,cleanup_code=CASE WHEN cleanup_status='failed' OR (job_id IS NULL AND $6 IN ('failed','unconfirmed')) OR (job_id IS NOT NULL AND COALESCE((SELECT r.cleanup_status FROM tool_remote_calls r WHERE r.execution_id=tool_executions.id),'unconfirmed') IN ('failed','unconfirmed')) THEN 'cleanup_unconfirmed' ELSE NULL END,cost_basis=$7 WHERE id=$1 AND outcome='running' RETURNING *",
        [id, outcome, code, cost, at, cleanup, basis, stop?.code ?? null],
      );
      if (r.rows[0]) await this.settleReservation(c, id, cost, basis, evidence);
      const existing =
        r.rows[0] ??
        (await c.query<Row>("SELECT * FROM tool_executions WHERE id=$1", [id])).rows[0];
      if (!existing) throw new ToolError("audit_missing");
      await c.query("COMMIT");
      return record(existing);
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  /** Caller MUST hold the audit row lock. Null when the audit is missing or already terminal.
   * `evidence` is null whenever effects cannot be disproved, including every pre-0025
   * in-process row, a missing private call and a Completed Job without a start marker.
   * `validation_receipt` needs a Job that permanently failed as invalid_input and a receipt for
   * exactly the charge bound at admission. */
  private async settlementEvidence(c: PoolClient, id: string): Promise<SettlementState | null> {
    const r = await c.query<{
      held: string | null;
      rejection_cost: string | null;
      evidence: SettlementState["evidence"];
      in_process: boolean;
      stop_code: SettlementState["stopCode"];
      deadline_at_ms: string;
      now_ms: string;
    }>(
      `SELECT b.cost_micros::text AS held,r.rejection_cost_micros::text AS rejection_cost,
        e.execution_mode='in-process' AS in_process,e.stop_code,
        e.admission_deadline_at_ms::text AS deadline_at_ms,
        (extract(epoch FROM clock_timestamp())*1000)::bigint::text AS now_ms,
        CASE
        WHEN e.execution_mode='remote' AND NOT EXISTS (SELECT 1 FROM jobs x WHERE x.id=e.id OR x.id=e.job_id)
          THEN 'remote_not_admitted'
        WHEN e.execution_mode='remote' AND j.status<>'Completed' AND r.result IS NULL
          AND r.cleanup_status='not_required' THEN 'remote_not_started'
        WHEN e.execution_mode='remote' AND j.status='Failed' AND j.failure_reason='invalid_input'
          AND r.result IS NULL AND r.cleanup_status='succeeded' AND r.start_count=1
          AND r.rejection_code='invalid_input' AND r.rejection_cost_micros BETWEEN 1 AND b.cost_micros
          AND r.rejection_cost_micros=(r.call->>'validationCostMicros')::bigint
          THEN 'validation_receipt'
        WHEN e.execution_mode='in-process' AND e.execution_start='not_started'
          AND NOT EXISTS (SELECT 1 FROM jobs x WHERE x.id=e.id OR x.id=e.job_id)
          THEN 'in_process_not_started'
        END AS evidence
      FROM tool_executions e
      LEFT JOIN tool_cost_reservations b ON b.execution_id=e.id
      LEFT JOIN tool_remote_calls r ON r.execution_id=e.id
      LEFT JOIN jobs j ON j.id=e.job_id AND j.job_type='tool.execute.v1'
      WHERE e.id=$1 AND e.outcome='running'`,
      [id],
    );
    const row = r.rows[0];
    return row
      ? {
          held: Number(row.held ?? 0),
          rejectionCost: row.rejection_cost === null ? null : Number(row.rejection_cost),
          evidence: row.evidence,
          inProcess: row.in_process,
          stopCode: row.stop_code,
          deadlineAtMs: Number(row.deadline_at_ms),
          nowMs: Number(row.now_ms),
        }
      : null;
  }
  /** Same transaction as the terminal audit. The original amount survives in the history row. */
  private async settleReservation(
    c: PoolClient,
    id: string,
    cost: number,
    basis: CostBasis,
    evidence: SettlementEvidence,
  ): Promise<void> {
    const held = (
      await c.query<{ project_id: string; cost_micros: string }>(
        "SELECT project_id,cost_micros::text FROM tool_cost_reservations WHERE execution_id=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
    if (!held) return;
    await c.query("UPDATE tool_cost_reservations SET cost_micros=$2 WHERE execution_id=$1", [
      id,
      cost,
    ]);
    await c.query(
      `INSERT INTO tool_budget_transitions
      (execution_id,sequence,project_id,kind,previous_micros,cost_micros,cost_basis,evidence,recorded_at_ms)
      VALUES ($1,2,$2,'settled',$3,$4,$5,$6,(extract(epoch FROM clock_timestamp())*1000)::bigint)`,
      [id, held.project_id, held.cost_micros, cost, basis, evidence],
    );
  }
  async noteCleanupFailure(id: string): Promise<void> {
    await this.pool.query(
      "UPDATE tool_executions SET cleanup_status='failed',cleanup_code='cleanup_unconfirmed' WHERE id=$1 AND outcome='running'",
      [id],
    );
  }
  async confirmCleanup(id: string, status: CleanupStatus): Promise<void> {
    if (status === "unconfirmed") return;
    await this.pool.query(
      `UPDATE tool_executions SET cleanup_status=$2,cleanup_code=CASE WHEN $2='failed' THEN 'cleanup_unconfirmed' ELSE NULL END
      WHERE id=$1 AND cleanup_status='unconfirmed'`,
      [id, status],
    );
  }
  async requestStop(id: string, code: "cancelled" | "timed_out"): Promise<void> {
    if (code !== "cancelled" && code !== "timed_out") throw new ToolError("invalid_call");
    await this.pool.query(
      "UPDATE tool_executions SET stop_code=COALESCE(stop_code,$2) WHERE id=$1 AND outcome='running'",
      [id, code],
    );
  }
  async pendingRemote(limit: number, executionId?: string): Promise<readonly ExecutionRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new ToolError("invalid_query");
    if (executionId) checkedId(executionId);
    // Filter terminal Jobs before LIMIT: active work cannot starve restart reconciliation.
    const r = await this.pool.query<Row>(
      `SELECT e.* FROM tool_executions e JOIN jobs j ON j.id=e.job_id
      WHERE (e.outcome='running' OR (e.cleanup_status='unconfirmed' AND EXISTS (SELECT 1 FROM tool_remote_calls r WHERE r.execution_id=e.id AND r.cleanup_status<>'unconfirmed'))) AND j.status IN ('Completed','Failed','Cancelled') AND ($2::uuid IS NULL OR e.id=$2)
      ORDER BY e.started_at_ms,e.id LIMIT $1`,
      [limit, executionId ?? null],
    );
    return r.rows.map(record);
  }
  async attachJob(id: string, jobId: string, ownerId?: string): Promise<void> {
    if (id !== jobId) throw new ToolError("remote_binding_mismatch");
    const r = await this.pool.query(
      `UPDATE tool_executions SET job_id=$2 WHERE id=$1 AND outcome='running' AND stop_code IS NULL
      AND admission_deadline_at_ms > (extract(epoch FROM clock_timestamp())*1000)::bigint
      AND (admission_owner_id IS NULL OR admission_owner_id=$3::uuid) AND (job_id IS NULL OR job_id=$2)`,
      [id, jobId, ownerId ?? null],
    );
    if (r.rowCount !== 1) throw new ToolError("timed_out");
  }
  async recoverAdmissions(
    limit: number,
    executionId?: string,
    policies: readonly AdmissionPolicy[] = [],
  ): Promise<readonly ExecutionRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new ToolError("invalid_query");
    if (executionId) checkedId(executionId);
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      // Job insertion takes the same audit lock in the outbox trigger. Thus there is no
      // Upgrade expired pre-lease audits from trusted registered immutable name/version.
      // Active old coordinators retain their original lease until its declared expiry.
      await c.query(
        `UPDATE tool_executions e SET admission_owner_id=e.id,
        admission_deadline_at_ms=e.started_at_ms+p.timeout_ms,execution_mode=p.mode
        FROM jsonb_to_recordset($1::jsonb) AS p(name text,version text,timeout_ms bigint,mode text)
        WHERE e.admission_owner_id IS NULL AND e.outcome='running' AND e.tool_name=p.name
        AND e.tool_version=p.version AND e.started_at_ms+p.timeout_ms <= (extract(epoch FROM clock_timestamp())*1000)::bigint
        AND ($2::uuid IS NULL OR e.id=$2)`,
        [
          JSON.stringify(
            policies.map((p) => ({
              name: p.name,
              version: p.version,
              timeout_ms: p.timeoutMs,
              mode: p.mode,
            })),
          ),
          executionId ?? null,
        ],
      );
      // check/settle race, including an insert already in-flight when expiry wins.
      // Repair an interrupted historical attachment only from an existing, outbox-bound
      // canonical Job and matching private identity; the dispatcher still validates its receipt.
      await c.query(
        `UPDATE tool_executions e SET job_id=j.id FROM jobs j,tool_remote_calls r,tool_job_publications p
        WHERE e.job_id IS NULL AND e.outcome='running' AND j.id=e.id AND r.execution_id=e.id AND p.job_id=j.id
        AND j.job_type='tool.execute.v1' AND j.subject_kind='project' AND j.subject_id=e.project_id
        AND j.payload->>'executionId'=e.id::text AND j.payload->>'schemaVersion'='1'
        AND r.call->>'executionId'=e.id::text AND r.call->>'projectId'=e.project_id::text
        AND r.call->>'callerId'=e.caller_id::text AND r.call->>'inputHash'=e.input_hash
        AND r.call->>'name'=e.tool_name AND r.call->>'version'=e.tool_version
        AND ($1::uuid IS NULL OR e.id=$1)`,
        [executionId ?? null],
      );
      const candidates = await c.query<
        Row & { admission_deadline_at_ms: string; execution_mode: string; execution_start: string }
      >(
        `SELECT e.* FROM tool_executions e WHERE e.outcome='running'
        AND e.admission_deadline_at_ms <= (extract(epoch FROM clock_timestamp())*1000)::bigint
        AND ($2::uuid IS NULL OR e.id=$2) AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id=e.id OR j.id=e.job_id)
        ORDER BY e.admission_deadline_at_ms,e.id LIMIT $1 FOR UPDATE OF e SKIP LOCKED`,
        [limit, executionId ?? null],
      );
      const recovered: ExecutionRecord[] = [];
      for (const e of candidates.rows) {
        // Recheck after acquiring the row lock: a concurrent inserter may have committed
        // while this statement waited. Never infer success or release Job-backed exposure.
        const { admitted, now_ms } = (
          await c.query<{ admitted: boolean; now_ms: string }>(
            `SELECT EXISTS (SELECT 1 FROM jobs WHERE id=$1 OR id=$2) AS admitted,
            (extract(epoch FROM clock_timestamp())*1000)::bigint::text AS now_ms`,
            [e.id, e.job_id],
          )
        ).rows[0]!;
        if (admitted) continue;
        // This row is locked and past its deadline, so neither start marker can commit any more.
        // An in-process start that did commit may have had effects: keep its maximum exposure.
        const remote = e.execution_mode === "remote";
        const notStarted = e.execution_mode === "in-process" && e.execution_start === "not_started";
        const unused = remote || notStarted || e.cost_basis === "none";
        const cost = unused ? 0 : Number(e.cost_micros);
        const basis: CostBasis = unused ? "none" : e.cost_basis;
        const outcome = e.stop_code === "cancelled" ? "cancelled" : "timed_out";
        // Same times as stopFor: a cancellation has no recorded time, so it ends when decided.
        const at = outcome === "cancelled" ? now_ms : e.admission_deadline_at_ms;
        const r = await c.query<Row>(
          `UPDATE tool_executions SET outcome=$2,code=$2,stop_code=COALESCE(stop_code,$2),
          finished_at_ms=GREATEST(started_at_ms,$7::bigint),cost_micros=$3,cost_basis=$4,
          cleanup_status=$5,cleanup_code=$6 WHERE id=$1 AND outcome='running' RETURNING *`,
          [
            e.id,
            outcome,
            cost,
            basis,
            unused ? "not_required" : "unconfirmed",
            unused ? null : "cleanup_unconfirmed",
            at,
          ],
        );
        if (r.rows[0]) {
          await this.settleReservation(
            c,
            e.id,
            cost,
            basis,
            remote
              ? "remote_not_admitted"
              : notStarted
                ? "in_process_not_started"
                : "effects_unconfirmed",
          );
          recovered.push(record(r.rows[0]));
        }
      }
      await c.query("COMMIT");
      return recovered;
    } catch (error) {
      await c.query("ROLLBACK");
      throw error;
    } finally {
      c.release();
    }
  }
  async get(id: string): Promise<ExecutionRecord | null> {
    checkedId(id);
    const r = await this.pool.query<Row>("SELECT * FROM tool_executions WHERE id=$1", [id]);
    return r.rows[0] ? record(r.rows[0]) : null;
  }
  async list(projectId: string, limit: number): Promise<readonly ExecutionRecord[]> {
    const r = await this.pool.query<Row>(
      "SELECT * FROM tool_executions WHERE project_id=$1 ORDER BY started_at_ms DESC,id LIMIT $2",
      [projectId, limit],
    );
    return r.rows.map(record);
  }
}
/** Authenticated identity is supplied by the server. No role or grants are trusted from model input. */
export class PostgresToolAuthority implements ToolAuthority {
  constructor(
    private readonly pool: Pool,
    private readonly loadTimeline: (projectId: string, timelineId: string) => Promise<Timeline>,
  ) {}
  async authorize(call: AuthorityRequest, permissions: readonly ToolPermission[]): Promise<void> {
    if (
      !Array.isArray(permissions) ||
      permissions.some(
        (p) =>
          ![
            "project.read",
            "timeline.propose",
            "asset.read",
            "analysis.read",
            "render.create",
            "memory.write",
          ].includes(p),
      ) ||
      !["project", "asset", "timeline", "font", "library_music", "library_broll"].includes(
        call.resource.kind,
      )
    )
      throw new ToolError("denied");
    checkedId(call.callerId);
    checkedId(call.projectId);
    const defaultFont = call.resource.kind === "font" && isDefaultFont(call.resource.id);
    if (!defaultFont) checkedId(call.resource.id);
    const r = await this.pool.query<{ role: string }>(
      `SELECT m.role FROM project_memberships m JOIN projects p ON p.id=m.project_id JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND m.user_id=$2 AND p.deleted_at IS NULL`,
      [call.projectId, call.callerId],
    );
    const role = r.rows[0]?.role;
    if (!["owner", "editor", "viewer"].includes(role ?? "")) throw new ToolError("denied");
    if (
      permissions.some((p) => !["project.read", "asset.read", "analysis.read"].includes(p)) &&
      role !== "owner" &&
      role !== "editor"
    )
      throw new ToolError("denied");
    if (
      permissions.some((p) => p === "timeline.propose" || p === "memory.write") &&
      call.resource.kind !== "timeline"
    )
      throw new ToolError("denied");
    if (call.resource.kind === "project" && call.resource.id !== call.projectId)
      throw new ToolError("denied");
    if (call.resource.kind === "asset") {
      const a = await this.pool.query(
        "SELECT id FROM media_assets WHERE id=$1 AND project_id=$2 UNION ALL SELECT id FROM derived_assets WHERE id=$1 AND project_id=$2 AND kind='edited-video'",
        [call.resource.id, call.projectId],
      );
      if (a.rowCount !== 1) throw new ToolError("denied");
    } else if (call.resource.kind === "library_music" || call.resource.kind === "library_broll") {
      const a = await this.pool.query(
        "SELECT id FROM assets WHERE id=$1 AND category=$2 AND trust_level=ANY($3::text[])",
        [
          call.resource.id,
          call.resource.kind === "library_music" ? "music" : "broll",
          REVIEWED_TRUST_LEVELS,
        ],
      );
      if (a.rowCount !== 1) throw new ToolError("denied");
    } else if (call.resource.kind === "font") {
      // The fonts the AI may use (US-408): all of them until somebody saves a selection, then only
      // the selected ones. A row in `fonts` exists only for a validated font (US-406); a default
      // font has none.
      const f = await this.pool.query(
        defaultFont
          ? "SELECT p.id FROM projects p LEFT JOIN project_font_selections s ON s.project_id=p.id WHERE p.id=$2 AND (s.project_id IS NULL OR s.fonts ? $1::text)"
          : "SELECT f.id FROM fonts f LEFT JOIN project_font_selections s ON s.project_id=f.project_id WHERE f.id=$1 AND f.project_id=$2 AND (s.project_id IS NULL OR s.fonts ? f.id::text)",
        [call.resource.id, call.projectId],
      );
      if (f.rowCount !== 1) throw new ToolError("denied");
    } else if (call.resource.kind === "timeline") {
      const t = await this.timeline(call.projectId, call.resource.id);
      if (t.projectId !== call.projectId || t.id !== call.resource.id)
        throw new ToolError("denied");
    }
  }
  timeline(projectId: string, timelineId: string): Promise<Timeline> {
    return this.loadTimeline(projectId, timelineId);
  }
}
