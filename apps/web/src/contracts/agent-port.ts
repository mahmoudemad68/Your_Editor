import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";
import type { Provenance } from "./workspace-mode";

export type AgentRunStatus =
  | "queued"
  | "planning"
  /** The plan is ready and waits for the user's approval before any change is applied. */
  | "awaiting-approval"
  | "applying"
  | "completed"
  | "failed"
  | "cancelled";

export type AgentStageStatus =
  | "pending"
  | "running"
  /** The first change-making stage of a plan that waits for approval. */
  | "needs-approval"
  | "completed"
  | "failed"
  | "skipped";

/**
 * Sanitized view of an agent run (D9): stage names, tool names, status and change summaries
 * only. No prompts, operands, private reasoning or cost/usage figures.
 */
export interface SampleRunAudit {
  readonly title: string;
  readonly approval: "approved" | "requested" | "not-reached";
  readonly changes: readonly {
    readonly id: string;
    readonly label: string;
    readonly before: string;
    readonly after: string;
    readonly undone: boolean;
  }[];
}

export interface AgentRunView {
  readonly runId: string;
  readonly projectId: string;
  readonly status: AgentRunStatus;
  readonly planSummary: readonly string[];
  readonly stages: readonly {
    readonly name: string;
    readonly tool: string | null;
    readonly status: AgentStageStatus;
  }[];
  readonly appliedChanges: readonly string[];
  /** Safe stop reason for failed or cancelled runs. */
  readonly stopReason: string | null;
  readonly provenance: Provenance;
  readonly sampleAudit?: SampleRunAudit;
}

export interface AgentPromptRequest {
  readonly prompt: string;
  readonly timelineId: string;
  /** Saved timeline state the plan is based on (compare-and-swap identity). */
  readonly stateSha256: string;
  /**
   * Stop after planning, before any change is applied, until `approveRun` is called. The run
   * then reports `awaiting-approval`.
   */
  readonly requireApproval?: boolean;
}

export interface AgentPort {
  readonly availability: {
    readonly startFromPrompt: CapabilityAvailability;
    readonly readRun: CapabilityAvailability;
    readonly cancelRun: CapabilityAvailability;
    readonly approveRun: CapabilityAvailability;
  };
  startFromPrompt(
    projectId: string,
    request: AgentPromptRequest,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
  readRun(
    projectId: string,
    runId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
  /** Requests cancellation. The returned view is authoritative, including a completed race. */
  cancelRun(
    projectId: string,
    runId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
  /** Approves a run that is `awaiting-approval`; its changes are then applied. */
  approveRun(
    projectId: string,
    runId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
}
