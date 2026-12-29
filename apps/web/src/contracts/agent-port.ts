import type {
  AgentRunAdmission,
  AgentRunEventListener,
  AgentRunRecord,
} from "../agent-run-contract";
import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";
import type { PlatformPreset, TargetPlatform } from "./platform-presets";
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

const STATUS_BY_STATE = {
  Pending: "queued",
  Observing: "planning",
  Planning: "planning",
  Executing: "applying",
  Rendering: "applying",
  Evaluating: "applying",
  Completed: "completed",
  Failed: "failed",
  Cancelled: "cancelled",
} as const satisfies Record<AgentRunRecord["state"], AgentRunStatus>;

/** Status of a live run from its backend state. */
export const agentRunStatus = (state: AgentRunRecord["state"]): AgentRunStatus =>
  STATUS_BY_STATE[state];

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

type RunPlanning = Extract<AgentRunRecord, { schemaVersion: "1.1.0" }>["planning"];
export type RunRefusal = NonNullable<RunPlanning["refusal"]>;
export type SkippedStage = NonNullable<RunPlanning["skippedStages"]>[number];

/** Backend facts of a live run. Absent on demo runs. */
export interface AgentRunExecution {
  readonly state: AgentRunRecord["state"];
  readonly source: { readonly timelineId: string; readonly stateSha256: string } | null;
  /** Render job of the run's output, once the run has requested one. */
  readonly renderJobId: string | null;
  /** Server timestamp in integer milliseconds since the epoch, as a decimal string. */
  readonly createdAt: string;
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
  /** Why the request of the run cannot be met, with the cap that it exceeds. */
  readonly refusal?: RunRefusal;
  /** Stages that the result went without. */
  readonly skippedStages?: readonly SkippedStage[];
  readonly provenance: Provenance;
  readonly sampleAudit?: SampleRunAudit;
  readonly execution?: AgentRunExecution;
}

/** Output format chosen in the new-project wizard. */
export interface AgentRunBrief {
  readonly platform: TargetPlatform;
  readonly aspectRatio: PlatformPreset["aspect"];
  readonly durationSeconds: number;
}

export interface AgentPromptRequest {
  readonly prompt: string;
  readonly brief?: AgentRunBrief;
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
    readonly startRun?: CapabilityAvailability;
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
  /**
   * Starts a run without a prompt, bound to a saved timeline when `source` is given. Repeating
   * an `idempotencyKey` returns the run it already admitted.
   */
  startRun?(
    projectId: string,
    admission: AgentRunAdmission,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
  /** Follows a run's recorded steps, from the first one. Returns the unsubscribe function. */
  subscribeRun?(projectId: string, runId: string, listener: AgentRunEventListener): () => void;
}
