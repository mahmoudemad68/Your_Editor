import type { AgentApi } from "@editagent/agent-core";
/** Port token, not a second lifecycle implementation. */
export const AGENT_RUNS = Symbol("AgentRuns");
export type AgentRuns = AgentApi;

/** Telemetry only. Nothing may authorize, route or select work by its answer. */
export interface AgentRenderTraces {
  /** The stored `traceparent` of each run of this actor that waits for a render of the project. */
  renderTraceParents(actor: string, project: string): Promise<readonly string[]>;
}
