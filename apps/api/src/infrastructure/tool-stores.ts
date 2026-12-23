import {
  PostgresCaptionEvidence,
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  ToolError,
} from "@editagent/tool-sdk";
import { DatabaseUnavailable } from "../application/database-unavailable.js";

/**
 * ToolExecutor's own code for a store that failed. Tool, permission and input
 * failures have other codes.
 */
const STORE_FAILURE = "audit_recovery_failed";

/**
 * ToolExecutor reports a store error it cannot record as STORE_FAILURE. One that it
 * can record, because the database answers again, would end as execution_failed, like
 * a defect in a tool. It keeps the code of a ToolError, so name the outage here.
 */
async function named<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw error instanceof DatabaseUnavailable ? new ToolError(STORE_FAILURE) : error;
  }
}

/** True when ToolExecutor failed because the database did, not the tool or its input. */
export function isToolStoreFailure(error: unknown): boolean {
  return error instanceof ToolError && error.code === STORE_FAILURE;
}

/* The stores to give a ToolExecutor in the API. Code that calls a store directly uses
 * the base class, and gets DatabaseUnavailable itself. The other audit methods that a
 * proposal uses need no override: the executor already ends a store error in them as
 * STORE_FAILURE. */

export class ExecutorAudit extends PostgresToolAuditRepository {
  override reserve(...args: Parameters<PostgresToolAuditRepository["reserve"]>): Promise<void> {
    return named(super.reserve(...args));
  }

  override markStarted(
    ...args: Parameters<PostgresToolAuditRepository["markStarted"]>
  ): Promise<void> {
    return named(super.markStarted(...args));
  }

  /** A success is settled where a store error would count as a defect in the tool. */
  override finish(...args: Parameters<PostgresToolAuditRepository["finish"]>) {
    return named(super.finish(...args));
  }
}

export class ExecutorAuthority extends PostgresToolAuthority {
  override authorize(...args: Parameters<PostgresToolAuthority["authorize"]>): Promise<void> {
    return named(super.authorize(...args));
  }

  override timeline(...args: Parameters<PostgresToolAuthority["timeline"]>) {
    return named(super.timeline(...args));
  }
}

export class ExecutorCaptionEvidence extends PostgresCaptionEvidence {
  override read(...args: Parameters<PostgresCaptionEvidence["read"]>) {
    return named(super.read(...args));
  }
}
