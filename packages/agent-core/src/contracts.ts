import {
  AGENT_STATES,
  AGENT_STOP_REASONS,
  uuidV7,
  type AgentState,
  type AgentStopReason,
  type EditCommand,
} from "@editagent/domain";
import {
  AgentRunSchema,
  type ModelAuditV1,
  type PlanningStop,
  type RunProblem,
  type RunRevision,
  type SkippedStage,
} from "@editagent/schemas";
export {
  agentRunCurrentOpenApiSchema as agentRunOpenApiSchema,
  agentEventCurrentOpenApiSchema as agentStepEventOpenApiSchema,
  agentAuditCurrentOpenApiSchema as agentAuditPageOpenApiSchema,
  agentExportCurrentOpenApiSchema as agentExportOpenApiSchema,
  agentRunListOpenApiSchema,
} from "@editagent/schemas";

export const AGENT_QUEUE = "agent-runs-v1";
export const AGENT_JOB_TYPE = "agent.run.v1";
/** Admission, model and tool phase of a run. */
export const AGENT_DEADLINE_MS = 120_000;
/** How long a run waits for its render. It starts when the render is requested, and the time before
 * that does not count. A 45-second captioned 1080x1920 render took 326.7 s
 * (docs/contracts/rendering-validation.md). */
export const AGENT_RENDER_BUDGET_MS = 900_000;
export const AGENT_RENDER_BUDGET_MAX_MS = 3_600_000;
/** The delivery must outlive both phases at any configured budget, so it is not configurable. */
export const AGENT_JOB_TIMEOUT_MS = AGENT_DEADLINE_MS + AGENT_RENDER_BUDGET_MAX_MS;
export function checkedRenderBudget(ms: number): number {
  if (!Number.isSafeInteger(ms) || ms < 1000 || ms > AGENT_RENDER_BUDGET_MAX_MS)
    throw new AgentError("invalid_input");
  return ms;
}
/** Runs that one worker handles at the same time. A run that waits for its render keeps its place,
 * so a further run starts late only when this many are at work. */
export const AGENT_RUN_CONCURRENCY = 4;
/** Each run can hold two connections while it asks for its render: the transaction, and a heartbeat
 * that waits for its row. The publisher needs one, the cleanup of abandoned renders holds one while
 * it waits for the queue, and one must stay free for the queries inside those transactions. A smaller
 * pool could stop every run. */
export function checkedRunConcurrency(runs: number, poolSize: number, cleanup = false): number {
  if (!Number.isSafeInteger(runs) || runs < 1 || 2 * runs + (cleanup ? 3 : 2) > poolSize)
    throw new AgentError("invalid_input");
  return runs;
}
export const AGENT_MAX_STEPS = 64;
export class AgentError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "forbidden"
      | "invalid_input"
      | "conflict"
      | "fenced"
      /** A short-form request without the platform or without the length. */
      | "target_required"
      /** A revision on a server that has no planner. */
      | "planner_not_configured",
  ) {
    super(code);
  }
}
export interface AgentRunView {
  schemaVersion: "1.0.0" | "1.1.0";
  id: string;
  projectId: string;
  state: AgentState;
  revision: number;
  sequence: number;
  checkpoint: number;
  generation: number;
  stopReason: AgentStopReason | null;
  createdAtMs: number;
  updatedAtMs: number;
  deadlineAtMs: number;
  source: { timelineId: string; stateSha256: string } | null;
  runtime:
    | { driver: "infrastructure-v1"; planner: "not_configured" }
    | { driver: "controlled-loop-v1"; planner: "replay_only" | "configured" };
  planning?: {
    schemaVersion: "1.0.0";
    stopReason: PlanningStop | null;
    renderJobId: string | null;
    toolAttempts: number;
    skippedStages?: SkippedStage[];
    refusal?: RunProblem;
    revision?: RunRevision;
  };
}
export interface AgentEvent {
  schemaVersion: "1.0.0" | "1.1.0";
  id: string;
  runId: string;
  sequence: number;
  revision: number;
  state: AgentState;
  kind:
    | "admitted"
    | "transition"
    | "tool_intent"
    | "tool_result"
    | "recovered"
    | "model_intent"
    | "model_result"
    | "planning_feedback"
    | "plan_committed"
    | "render_intent"
    | "render_result";
  summary:
    | "RUN_ADMITTED"
    | "STATE_CHANGED"
    | "TOOL_STARTED"
    | "TOOL_FINISHED"
    | "CHECKPOINT_RESTORED"
    | "MODEL_STARTED"
    | "MODEL_FINISHED"
    | "PLAN_REJECTED"
    | "PLAN_COMMITTED"
    | "RENDER_STARTED"
    | "RENDER_FINISHED";
  atMs: number;
  correlationId: string;
  requestCorrelationSha256: string;
  stopReason: AgentStopReason | null;
  tool: {
    name: string;
    version: string;
    inputSha256: string;
    outputSha256: string | null;
    receiptId: string;
    outcome: "running" | "succeeded" | "failed" | "unconfirmed";
    durationMs: number | null;
    costMicros: number | null;
  } | null;
  tokens: { input: number | null; output: number | null } | null;
  tokenMeasurement:
    | "not_applicable"
    | "provider_reported"
    | "offline_http_fixture"
    | "synthetic_replay"
    | "unavailable";
  decision: "no_llm" | "runtime" | "model" | "tool_execution";
  model?: ModelAuditV1 | null;
  renderWaitMs?: number;
}
export interface AuditPage {
  schemaVersion: "1.0.0" | "1.1.0";
  run: AgentRunView;
  events: AgentEvent[];
  nextCursor: string | null;
  throughSequence: number;
}
/** Bounded newest-first history of one project. */
export interface AgentRunList {
  schemaVersion: "1.0.0";
  runs: AgentRunView[];
  hasMore: boolean;
}
type TimedCaption = Extract<EditCommand, { type: "AddTimedCaption" }>;
/** A caption command without its words. `replayAgentCommands` builds the blocks again. */
export type ExportedCaption = Omit<TimedCaption, "payload"> & {
  readonly payload: {
    readonly caption: Omit<TimedCaption["payload"]["caption"], "blocks"> & {
      readonly blocksSha256: string;
    };
  };
};
export type ExportedCommand = Exclude<EditCommand, TimedCaption> | ExportedCaption;
export interface AgentExport extends AuditPage {
  replay: {
    mode: "apply_commands_to_original_snapshot_only";
    source: AgentRunView["source"];
    commands: readonly {
      stepId: string;
      receiptId: string;
      basisSha256: string;
      resultSha256: string;
      commands: readonly ExportedCommand[];
    }[];
    effects: "never_reexecute_tools";
  };
}
export interface AgentApi {
  start(
    actor: string,
    project: string,
    input: unknown,
    correlationId: string,
  ): Promise<AgentRunView>;
  /** `before` is a run of the same project; the page then starts at the next older run. */
  list(actor: string, project: string, limit?: number, before?: string): Promise<AgentRunList>;
  get(actor: string, project: string, id: string): Promise<AgentRunView>;
  cancel(actor: string, project: string, id: string): Promise<AgentRunView>;
  audit(
    actor: string,
    project: string,
    id: string,
    cursor?: string,
    limit?: number,
  ): Promise<AuditPage>;
  export(
    actor: string,
    project: string,
    id: string,
    cursor?: string,
    limit?: number,
  ): Promise<AgentExport>;
  events(actor: string, project: string, id: string, after?: string): Promise<AgentEvent[]>;
}
export function checkedUuid(value: string): string {
  try {
    return uuidV7(value);
  } catch {
    throw new AgentError("invalid_input");
  }
}
export function assertRun(value: AgentRunView): AgentRunView {
  if (!AgentRunSchema.safeParse(value).success) throw new AgentError("invalid_input");
  checkedUuid(value.id);
  checkedUuid(value.projectId);
  if (
    !["1.0.0", "1.1.0"].includes(value.schemaVersion) ||
    !AGENT_STATES.includes(value.state) ||
    (value.stopReason !== null && !AGENT_STOP_REASONS.includes(value.stopReason)) ||
    ![
      value.revision,
      value.sequence,
      value.checkpoint,
      value.generation,
      value.createdAtMs,
      value.updatedAtMs,
      value.deadlineAtMs,
    ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    value.checkpoint > AGENT_MAX_STEPS ||
    (value.source !== null && !/^[a-f0-9]{64}$/.test(value.source.stateSha256))
  )
    throw new AgentError("invalid_input");
  return value;
}
