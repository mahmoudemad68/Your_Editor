import type { CaptionTrack } from "../editor-contract";
import type {
  CallOptions,
  CapabilityAvailability,
  CapabilityOutcome,
  MicrosecondString,
} from "./capability-outcome";

/**
 * A proposed transcript/caption correction (D5). Live captions stay source-bound and immutable;
 * corrections exist only as a planned demo layer and never rewrite analysis evidence.
 */
export interface CaptionCorrectionProposal {
  readonly trackId: string;
  readonly startUs: MicrosecondString;
  readonly endUs: MicrosecondString;
  readonly replacementText: string;
}

export interface CaptionsPort {
  readonly availability: {
    readonly readTracks: CapabilityAvailability;
    readonly proposeCorrection: CapabilityAvailability;
  };
  /** Caption tracks saved on a timeline. */
  readTracks(
    projectId: string,
    timelineId: string,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<readonly CaptionTrack[]>>;
  proposeCorrection(
    projectId: string,
    timelineId: string,
    proposal: CaptionCorrectionProposal,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<{ readonly proposalId: string }>>;
}
