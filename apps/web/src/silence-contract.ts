import type { EditorTimeline } from "./editor-contract";
import type { components } from "./generated/schema";
import type { ApiResult } from "./project-contract";

/**
 * Creator-reviewed silence removal (docs/contracts/silence-review.md). The server proposes cuts and
 * derives them again on confirmation. The browser returns IDs and pins, never a time.
 */
export type SilenceProposal = components["schemas"]["SilenceProposalDto"];
export type SilenceCut = components["schemas"]["SilenceCutDto"];
export type SilenceConfirmation = components["schemas"]["ConfirmSilenceDto"];
/** The web proxy drops the confirmed IDs of a past edit: only counts are shown. */
export type SilenceReceipt = Omit<components["schemas"]["SilenceReceiptDto"], "confirmedIds">;
export type ConfirmedSilence = EditorTimeline &
  Pick<components["schemas"]["ConfirmedSilenceDto"], "commandId" | "cutCount" | "removedUs">;

/** Sound kept at each end of a silence and around speech, in microseconds. The server enforces it. */
export const SILENCE_PADDING_US = ["50000", "100000", "250000", "500000", "1000000"] as const;
export type SilencePaddingUs = (typeof SILENCE_PADDING_US)[number];
export const DEFAULT_SILENCE_PADDING_US: SilencePaddingUs = "100000";

/** Same-origin transport. Browser implementation: presentation/silence-api. */
export interface SilenceReviewApi {
  propose(
    project: string,
    timeline: string,
    clip: string,
    paddingUs: string,
    signal: AbortSignal,
  ): Promise<ApiResult<SilenceProposal>>;
  history(
    project: string,
    timeline: string,
    signal: AbortSignal,
  ): Promise<ApiResult<readonly SilenceReceipt[]>>;
  apply(
    project: string,
    timeline: string,
    confirmation: SilenceConfirmation,
    signal: AbortSignal,
  ): Promise<ApiResult<ConfirmedSilence>>;
  undo(
    project: string,
    timeline: string,
    command: string,
    stateSha256: string,
    signal: AbortSignal,
  ): Promise<ApiResult<EditorTimeline>>;
}
