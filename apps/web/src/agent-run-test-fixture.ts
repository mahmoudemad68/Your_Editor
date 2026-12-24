import type { AgentRunEvent, AgentRunRecord } from "./agent-run-contract";

/** Synthetic agent-run contract data, shaped by the published schemas; not captured output. */
export const RUN_PROJECT = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
export const RUN_ID = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e50";
export const RUN_TIMELINE = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e51";
export const RUN_RENDER = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e52";
const STARTED = 1_790_000_000_000;

const eventId = (sequence: number) =>
  `018f6b6e-7c3a-7b2a-8d3e-${sequence.toString(16).padStart(12, "0")}`;

type InfrastructureRun = Extract<AgentRunRecord, { schemaVersion: "1.0.0" }>;
type PlannedRun = Extract<AgentRunRecord, { schemaVersion: "1.1.0" }>;

const base = {
  id: RUN_ID,
  projectId: RUN_PROJECT,
  state: "Pending" as const,
  revision: 0,
  sequence: 1,
  checkpoint: 0,
  generation: 0,
  stopReason: null,
  createdAtMs: STARTED,
  updatedAtMs: STARTED,
  deadlineAtMs: STARTED + 600_000,
};

/** A run of the production driver, which has no planner. */
export const agentRun = (change: Partial<InfrastructureRun> = {}): InfrastructureRun => ({
  schemaVersion: "1.0.0",
  ...base,
  source: null,
  runtime: { driver: "infrastructure-v1", planner: "not_configured" },
  ...change,
});

/** A run of the controlled loop, which can plan and render. */
export const plannedRun = ({
  renderJobId = null,
  ...change
}: Partial<PlannedRun> & { renderJobId?: string | null } = {}): PlannedRun => ({
  schemaVersion: "1.1.0",
  ...base,
  source: { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) },
  runtime: { driver: "controlled-loop-v1", planner: "replay_only" },
  planning: { schemaVersion: "1.0.0", stopReason: null, renderJobId, toolAttempts: 0 },
  ...change,
});

/** A finished or running short-form run, with what it says about its request and result. */
export const shortFormRun = ({
  planning,
  ...change
}: Partial<Omit<PlannedRun, "planning">> & {
  planning?: Omit<Partial<PlannedRun["planning"]>, "skippedStages"> & {
    skippedStages?: readonly NonNullable<PlannedRun["planning"]["skippedStages"]>[number][];
  };
} = {}): PlannedRun => {
  const run = plannedRun(change),
    { skippedStages, ...rest } = planning ?? {};
  return {
    ...run,
    planning: {
      ...run.planning,
      ...rest,
      ...(skippedStages ? { skippedStages: [...skippedStages] } : {}),
    },
  };
};

type Kind = AgentRunEvent["kind"];
const SUMMARY = {
  admitted: "RUN_ADMITTED",
  transition: "STATE_CHANGED",
  tool_intent: "TOOL_STARTED",
  tool_result: "TOOL_FINISHED",
  recovered: "CHECKPOINT_RESTORED",
  model_intent: "MODEL_STARTED",
  model_result: "MODEL_FINISHED",
  planning_feedback: "PLAN_REJECTED",
  plan_committed: "PLAN_COMMITTED",
  render_intent: "RENDER_STARTED",
  render_result: "RENDER_FINISHED",
} as const satisfies Record<Kind, string>;

export function runEvent(
  sequence: number,
  state: AgentRunEvent["state"],
  kind: Kind,
  extra: Partial<AgentRunEvent> = {},
): AgentRunEvent {
  return {
    schemaVersion: "1.1.0",
    id: eventId(sequence),
    runId: RUN_ID,
    sequence,
    revision: sequence,
    state,
    kind,
    summary: SUMMARY[kind],
    atMs: STARTED + sequence * 1000,
    correlationId: RUN_ID,
    requestCorrelationSha256: "c".repeat(64),
    stopReason: null,
    tool: null,
    tokens: null,
    tokenMeasurement: "not_applicable",
    decision: "runtime",
    model: null,
    ...extra,
  } as AgentRunEvent;
}

const toolCall = (outcome: "running" | "succeeded" | "failed") => ({
  name: "editing.trim-video" as const,
  version: "1.0.0" as const,
  inputSha256: "d".repeat(64),
  outputSha256: null,
  receiptId: "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e60",
  outcome,
  durationMs: null,
  costMicros: null,
});
const modelCall = (outcome: "running" | "succeeded") => ({
  callId: "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e61",
  providerProfile: {
    provider: "replay",
    modelId: "replay",
    modelVersion: "1",
    configurationVersion: "1",
    profileSha256: "e".repeat(64),
    evidence: "synthetic_replay",
  },
  ordinal: 0,
  requestSha256: "e".repeat(64),
  contextSha256: "e".repeat(64),
  promptId: "edit-plan",
  promptVersion: "1",
  templateHash: "e".repeat(64),
  outcome,
  reservation: { tokens: 1, costMicros: 0 },
  receipt: null,
  failure: null,
});

/** What the production worker records today: it stops at planning. */
export const UNPLANNED_STREAM: readonly AgentRunEvent[] = [
  runEvent(1, "Pending", "admitted"),
  runEvent(2, "Observing", "transition"),
  runEvent(3, "Planning", "transition"),
  runEvent(4, "Failed", "transition", { stopReason: "PLANNER_NOT_CONFIGURED" }),
];

/** A planned, edited and rendered run. */
export const COMPLETED_STREAM: readonly AgentRunEvent[] = [
  runEvent(1, "Pending", "admitted"),
  runEvent(2, "Observing", "transition"),
  runEvent(3, "Planning", "transition"),
  runEvent(4, "Planning", "model_intent", {
    decision: "model",
    model: modelCall("running"),
  } as Partial<AgentRunEvent>),
  runEvent(5, "Planning", "model_result", {
    decision: "model",
    model: modelCall("succeeded"),
  } as Partial<AgentRunEvent>),
  runEvent(6, "Planning", "plan_committed"),
  runEvent(7, "Executing", "transition"),
  runEvent(8, "Executing", "tool_intent", { tool: toolCall("running") }),
  runEvent(9, "Executing", "tool_result", { tool: toolCall("succeeded") }),
  runEvent(10, "Rendering", "transition"),
  runEvent(11, "Rendering", "render_intent"),
  runEvent(12, "Rendering", "render_result"),
  runEvent(13, "Evaluating", "transition"),
  runEvent(14, "Completed", "transition"),
];

export const sseFrame = (event: AgentRunEvent) =>
  `event: agent-step\nid: ${event.sequence}.${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
