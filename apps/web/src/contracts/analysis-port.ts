import type {
  CallOptions,
  CapabilityAvailability,
  CapabilityOutcome,
  MicrosecondString,
} from "./capability-outcome";
import type { Provenance } from "./workspace-mode";

/** One transcript segment on the source clock. Times are integer microseconds (ADR-008). */
export interface TranscriptSegmentView {
  readonly id: string;
  readonly startUs: MicrosecondString;
  readonly endUs: MicrosecondString;
  readonly text: string;
}

/**
 * Audio-context language observation over a range. It does not label individual words; that
 * limitation is part of the contract, not a UI choice.
 */
export interface LanguageRegionView {
  readonly startUs: MicrosecondString;
  readonly endUs: MicrosecondString;
  /** BCP 47 tag of the dominant language, or `mixed` / `unknown` when there is none. */
  readonly language: string;
}

export type TranscriptView =
  | {
      readonly status: "completed";
      readonly language: string;
      readonly segments: readonly TranscriptSegmentView[];
      readonly languageRegions: readonly LanguageRegionView[] | null;
    }
  | { readonly status: "pending" }
  | { readonly status: "not_available" }
  | { readonly status: "failed"; readonly reason: string };

/**
 * Silence measurement of the source. It comes from other jobs than the transcript, so it can end
 * later. `unavailable` is final until someone runs the analysis again.
 */
export type SilenceMeasurement = "pending" | "measured" | "unavailable";

export interface AudioPeakView {
  readonly atUs: MicrosecondString;
  readonly minimum: number;
  readonly maximum: number;
}

export interface AnalysisOverview {
  readonly mediaAssetId: string;
  /** Source identity the analysis belongs to. Demo values are `demo_`-prefixed tokens. */
  readonly sourceSha256: string;
  readonly transcript: TranscriptView;
  readonly silence: SilenceMeasurement;
  readonly waveformPeaks?: readonly AudioPeakView[];
  readonly provenance: Provenance;
}

export interface AnalysisPort {
  readonly availability: {
    readonly readOverview: CapabilityAvailability;
    readonly requestRetry: CapabilityAvailability;
  };
  readOverview(
    projectId: string,
    mediaAssetId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<AnalysisOverview>>;
  /** Retry a failed analyzer. No same-origin web route exists in production yet. */
  requestRetry(
    projectId: string,
    mediaAssetId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<{ readonly accepted: true }>>;
}
