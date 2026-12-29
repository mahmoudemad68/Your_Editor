import type { AgentRunEvent } from "../../agent-run-contract";

export type RunStepKind =
  "accepted" | "stage" | "tool" | "model" | "plan-rejected" | "plan" | "render";
export type RunStage = Exclude<
  AgentRunEvent["state"],
  "Pending" | "Completed" | "Failed" | "Cancelled"
>;

export interface RunStep {
  readonly key: string;
  readonly kind: RunStepKind;
  /** Set for `stage` steps. */
  readonly stage?: RunStage;
  /** Allowlisted tool name and version, set for `tool` steps. */
  readonly tool?: string;
  readonly status: "running" | "completed" | "failed" | "cancelled";
  readonly startedAtMs: number;
}

const settle = (steps: readonly RunStep[], status: RunStep["status"]): RunStep[] =>
  steps.map((step) => (step.status === "running" ? { ...step, status } : step));

/**
 * Folds one durable event into the visible step list. A start and its result become one step.
 * A render has no outcome of its own in the event, so it stays running until the next state change
 * proves that it succeeded or failed.
 */
export function applyRunEvent(steps: readonly RunStep[], event: AgentRunEvent): readonly RunStep[] {
  const step = (kind: RunStepKind, extra: Partial<RunStep> = {}): RunStep => ({
    key: event.id,
    kind,
    status: "completed",
    startedAtMs: event.atMs,
    ...extra,
  });
  const finish = (key: string, status: RunStep["status"]) =>
    steps.map((item) => (item.key === key ? { ...item, status } : item));

  switch (event.kind) {
    case "admitted":
      return [...steps, step("accepted")];
    case "transition":
      switch (event.state) {
        case "Failed":
          return settle(steps, "failed");
        case "Cancelled":
          return settle(steps, "cancelled");
        case "Completed":
        case "Pending":
          return settle(steps, "completed");
        default:
          return [
            ...settle(steps, "completed"),
            step("stage", { stage: event.state, status: "running" }),
          ];
      }
    case "tool_intent":
      if (!event.tool) return steps;
      return [
        ...steps,
        step("tool", {
          key: event.tool.receiptId,
          tool: `${event.tool.name}@${event.tool.version}`,
          status: "running",
        }),
      ];
    case "tool_result":
      if (!event.tool) return steps;
      return finish(
        event.tool.receiptId,
        event.tool.outcome === "succeeded" ? "completed" : "failed",
      );
    case "model_intent":
      if (!("model" in event) || !event.model) return steps;
      return [...steps, step("model", { key: event.model.callId, status: "running" })];
    case "model_result":
      if (!("model" in event) || !event.model) return steps;
      return finish(
        event.model.callId,
        event.model.outcome === "succeeded" ? "completed" : "failed",
      );
    case "planning_feedback":
      return [...steps, step("plan-rejected")];
    case "plan_committed":
      return [...steps, step("plan")];
    case "render_intent":
      return [...steps, step("render", { status: "running" })];
    default:
      // `recovered` is worker bookkeeping and `render_result` is settled by the next transition.
      return steps;
  }
}
