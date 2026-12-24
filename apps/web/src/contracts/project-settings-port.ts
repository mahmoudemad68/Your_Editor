import type {
  CallOptions,
  CapabilityAvailability,
  CapabilityOutcome,
  MicrosecondString,
} from "./capability-outcome";
import type { TargetPlatform } from "./platform-presets";
import type { Provenance } from "./workspace-mode";

/** Creative/output settings for a project. Production persists only the project name today. */
export interface ProjectSettingsView {
  readonly projectId: string;
  readonly targetPlatform: TargetPlatform | null;
  readonly targetDurationUs: MicrosecondString | null;
  readonly brandKitId: string | null;
  readonly provenance: Provenance;
}

export interface ProjectSettingsUpdate {
  readonly targetPlatform?: TargetPlatform | null;
  readonly targetDurationUs?: MicrosecondString | null;
  readonly brandKitId?: string | null;
}

export interface ProjectSettingsPort {
  readonly availability: {
    readonly read: CapabilityAvailability;
    readonly update: CapabilityAvailability;
  };
  read(projectId: string, options?: CallOptions): Promise<CapabilityOutcome<ProjectSettingsView>>;
  update(
    projectId: string,
    update: ProjectSettingsUpdate,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<ProjectSettingsView>>;
}
