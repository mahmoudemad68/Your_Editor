import type { EditorRender } from "../editor-contract";
import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";
import type { DemoProvenance } from "./workspace-mode";

export type RenderJobView = EditorRender;

/**
 * Result of a completed render.
 * Live results are short-lived signed links to the actual output of the user's timeline.
 * Demo results are labelled sample output and never claim to be the user's render.
 */
export type ExportResult =
  | {
      readonly kind: "signed-output";
      readonly previewUrl: string;
      readonly downloadUrl: string;
      readonly expiresInSeconds: number;
    }
  | {
      readonly kind: "demo-sample";
      readonly label: string;
      /** No sample media ships in this build; a later batch binds prepared clips here. */
      readonly sampleUrl: null;
      readonly provenance: DemoProvenance;
    };

export interface RenderRequest {
  readonly timelineId: string;
  readonly stateSha256: string;
  /** Idempotency key for the render request. */
  readonly requestId: string;
}

export interface ExportsPort {
  readonly availability: {
    readonly startRender: CapabilityAvailability;
    readonly validateOutput: CapabilityAvailability;
  };
  startRender(
    projectId: string,
    request: RenderRequest,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<RenderJobView>>;
  readRender(
    projectId: string,
    jobId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<RenderJobView>>;
  /** Requests cancellation. An already completed job stays completed. */
  cancelRender(
    projectId: string,
    jobId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<RenderJobView>>;
  readResult(
    projectId: string,
    jobId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<ExportResult>>;
  /** Output validation/critique. The API has it; no same-origin web route exists yet. */
  validateOutput(
    projectId: string,
    jobId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<{ readonly passed: boolean; readonly findings: readonly string[] }>>;
}
