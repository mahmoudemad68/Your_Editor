import type { EditorRender } from "../editor-contract";
import type { AgentRunStatus, AgentRunView, SampleRunAudit } from "./agent-port";
import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";

export interface RunHistoryEntry {
  readonly runId: string;
  readonly status: AgentRunStatus;
  /** Server timestamp in integer milliseconds since the epoch, as a decimal string. */
  readonly createdAt: string;
  readonly summary: string;
  readonly approval?: SampleRunAudit["approval"];
  readonly appliedCount?: number;
}

export interface RenderHistoryEntry {
  readonly jobId: string;
  readonly status: EditorRender["status"];
  readonly timelineId: string;
  readonly createdAt: string;
}

/** Project activity history. Production has no list APIs for runs or renders yet. */
export interface SamplePromptSummary {
  readonly runId: string;
  readonly title: string;
  readonly intent: string;
}

export interface HistoryPort {
  readonly availability: {
    readonly listRuns: CapabilityAvailability;
    readonly listRenders: CapabilityAvailability;
  };
  listRuns(
    projectId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<readonly RunHistoryEntry[]>>;
  listPromptSummaries?(
    projectId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<readonly SamplePromptSummary[]>>;
  undoRunChange?(
    projectId: string,
    runId: string,
    changeId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
  revertRun?(
    projectId: string,
    runId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AgentRunView>>;
  listRenders(
    projectId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<readonly RenderHistoryEntry[]>>;
}
