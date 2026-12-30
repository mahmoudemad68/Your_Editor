/** Rules for one model call that a live run and a restarted one share. */
import type { ModelAuditV1 } from "@editagent/schemas";
import { estimatePrice, type ModelUsage, type ProviderCapabilities } from "./provider.js";

export type BudgetStop = NonNullable<ModelAuditV1["budgetStop"]>;
type Reservation = ModelAuditV1["reservation"];
type Usage = Pick<ModelUsage, "inputTokens" | "outputTokens">;

export const aboveTokens = (usage: Usage, reserved: Reservation): boolean =>
  (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) > reserved.tokens;
/** Whether the usage that a reply reports is above what its own call reserved. The tokens come first.
 * Exactly the reservation is within it. Usage that is not reported counts as zero, and the
 * reservation stays charged in every case. */
export function budgetStopOf(
  capabilities: ProviderCapabilities,
  usage: Usage,
  reserved: Reservation,
): BudgetStop | null {
  if (aboveTokens(usage, reserved)) return "TOKEN_BUDGET";
  let cost: number | null;
  try {
    cost = estimatePrice(capabilities, usage.inputTokens ?? 0, usage.outputTokens ?? 0);
  } catch {
    // Too large for a number, so it is above every reservation.
    return "COST_BUDGET";
  }
  return cost !== null && cost > reserved.costMicros ? "COST_BUDGET" : null;
}
/** A reply came and cannot be used, so another one may be better. Nothing else is worth a repair. */
export const isRepairable = (failure: ModelAuditV1["failure"]): boolean =>
  failure === "invalid_response" || failure === "truncated";
