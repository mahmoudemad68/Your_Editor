import type { CallOptions, CapabilityAvailability, CapabilityOutcome } from "./capability-outcome";
import type { Provenance } from "./workspace-mode";

export type AssetKind = "audio" | "graphic" | "font" | "component" | "brand-kit";

/** Licence and approval state of a reusable asset. Unapproved assets are not eligible for use. */
export type AssetEligibility = "approved" | "pending-review" | "rejected";

export interface AssetSummary {
  readonly assetId: string;
  readonly kind: AssetKind;
  readonly name: string;
  readonly eligibility: AssetEligibility;
  readonly licence: string;
  readonly provenance: Provenance;
}

/** Project-scoped asset libraries (US-526). No production API exists yet. */
export interface AssetsPort {
  readonly availability: { readonly list: CapabilityAvailability };
  list(
    projectId: string,
    kind: AssetKind,
    options?: CallOptions,
  ): Promise<CapabilityOutcome<readonly AssetSummary[]>>;
}
