import type { EditorRender, EditorTimeline } from "../editor-contract";
import type { AgentRunStatus, AgentRunView, RunRefusal, SampleRunAudit } from "./agent-port";
import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";

export interface RunHistoryEntry {
  readonly runId: string;
  readonly status: AgentRunStatus;
  /** Server timestamp in integer milliseconds since the epoch, as a decimal string. */
  readonly createdAt: string;
  readonly summary: string;
  /** An authored sample from the run archive. */
  readonly archived?: true;
  readonly approval?: SampleRunAudit["approval"];
  readonly appliedCount?: number;
  /** Stop code of a failed or cancelled live run. */
  readonly stopReason?: string | null;
  readonly refusal?: RunRefusal;
  /** Admission to final state in whole milliseconds. Null while the run is active. Live runs only. */
  readonly durationMs?: number | null;
  /** Render job of a live run's output, once the run has requested one. */
  readonly renderJobId?: string | null;
  readonly timelineId?: string | null;
}

/** Newest runs first. */
export interface RunHistoryPage {
  readonly runs: readonly RunHistoryEntry[];
  /** Older runs exist after the last one of this page. */
  readonly hasMore: boolean;
}

export interface RenderHistoryEntry {
  readonly jobId: string;
  readonly status: EditorRender["status"];
  readonly timelineId: string;
  readonly createdAt: string;
}

export interface SamplePromptSummary {
  readonly runId: string;
  readonly title: string;
  readonly intent: string;
}

/**
 * Project activity and timeline history. Production lists agent runs; it has no list API for
 * renders and no timeline undo/redo API yet.
 */
export interface HistoryPort {
  /** Demo history can invalidate archived run data after a committed change. */
  subscribeRuns?(listener: () => void): () => void;
  readonly availability: {
    readonly listRuns: CapabilityAvailability;
    readonly listRenders: CapabilityAvailability;
    readonly undoTimeline: CapabilityAvailability;
    readonly redoTimeline: CapabilityAvailability;
  };
  listRuns(
    projectId: string,
    /** With `beforeRunId`, the page starts at the next run that is older than that one. */
    options?: CallOptions & { readonly beforeRunId?: string },
  ): Promise<CapabilityOutcome<RunHistoryPage>>;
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
  /**
   * Reverts the most recent timeline change. `stateSha256` is the saved state the user sees
   * (compare-and-swap); a different saved state is a conflict, never a silent overwrite.
   */
  undoTimeline(
    projectId: string,
    timelineId: string,
    stateSha256: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<EditorTimeline>>;
  /** Re-applies the change reverted by `undoTimeline`, with the same compare-and-swap rule. */
  redoTimeline(
    projectId: string,
    timelineId: string,
    stateSha256: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<EditorTimeline>>;
}
