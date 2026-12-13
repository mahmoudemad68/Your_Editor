import type { CallOptions, CapabilityOutcome } from "./capability-outcome";

export interface DemoMediaPort {
  /** Callers re-read their view when another workspace commits a media selection. */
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
