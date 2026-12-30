/** Rules for one model call that a live run and a restarted one share. */
import type { ModelAuditV1 } from "@editagent/schemas";
import { usagePrice, type ModelUsage, type ProviderCapabilities } from "./provider.js";

export type BudgetStop = NonNullable<ModelAuditV1["budgetStop"]>;
type Reservation = ModelAuditV1["reservation"];
type Usage = Pick<
  ModelUsage,
  "inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheWriteInputTokens"
>;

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
    cost = usagePrice(capabilities, usage);
  } catch {
    // Too large for a number, so it is above every reservation.
    return "COST_BUDGET";
  }
  return cost !== null && cost > reserved.costMicros ? "COST_BUDGET" : null;
}
/** A reply came and cannot be used, so another one may be better. Its receipt has to show what it
 * used: a call that may have cost anything is not followed by another one, and neither is any other
 * failure. The stored audit answers this, so it holds for a row of an older build too. */
export const isRepairable = ({
  failure,
  receipt,
}: Pick<ModelAuditV1, "failure" | "receipt">): boolean =>
  (failure === "invalid_response" || failure === "truncated") &&
  receipt !== null &&
  receipt.usage.inputTokens !== null &&
  receipt.usage.outputTokens !== null;
