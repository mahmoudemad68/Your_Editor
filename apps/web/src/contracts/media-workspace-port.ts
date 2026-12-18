import type { CallOptions, CapabilityOutcome } from "./capability-outcome";

export interface DemoMediaPort {
  /** Re-read the view after a local mutation settles or a refresh finds a committed change. */
  subscribe(listener: () => void): () => void;
  resetSelection(): Promise<CapabilityOutcome<void>>;
  addSample(
    projectId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<{ id: string; status: "added" | "already-present" }>>;
  removeSample(
    projectId: string,
    mediaId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<void>>;
}
