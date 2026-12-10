import type { CallOptions, CapabilityOutcome } from "./capability-outcome";

export interface DemoMediaPort {
  addSample(projectId: string, options?: CallOptions): Promise<CapabilityOutcome<{ id: string }>>;
  removeSample(
    projectId: string,
    mediaId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<void>>;
}
