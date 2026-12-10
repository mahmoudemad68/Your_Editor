import type { EditorRender, EditorTimeline } from "../editor-contract";
import type { AgentRunStatus } from "./agent-port";
import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";

export interface RunHistoryEntry {
  readonly runId: string;
  readonly status: AgentRunStatus;
  /** Server timestamp in integer milliseconds since the epoch, as a decimal string. */
  readonly createdAt: string;
  readonly summary: string;
}

export interface RenderHistoryEntry {
  readonly jobId: string;
  readonly status: EditorRender["status"];
  readonly timelineId: string;
  readonly createdAt: string;
}

/**
 * Project activity and timeline history. Production has no list APIs for runs or renders and no
 * timeline undo/redo API yet.
 */
export interface HistoryPort {
  readonly availability: {
    readonly listRuns: CapabilityAvailability;
    readonly listRenders: CapabilityAvailability;
    readonly undoTimeline: CapabilityAvailability;
    readonly redoTimeline: CapabilityAvailability;
  };
  listRuns(
    projectId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<readonly RunHistoryEntry[]>>;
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
