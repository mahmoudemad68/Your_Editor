import type { AnalysisSection } from "./contracts.js";
import { failureDetail, type AnalysisFailureCategory } from "@editagent/schemas";
export { ANALYSIS_FAILURES, failureDetail, type AnalysisFailureCategory } from "@editagent/schemas";
export class AnalysisAdmissionError extends Error {
  constructor(readonly category: "authorization_revoked" | "publication_fenced") {
    super(failureDetail(category).message);
  }
}
/** What ended a task that has no result. */
export function terminalFailureCategory(task: {
  status: string;
  failure_reason?: string | null;
  failure_category?: AnalysisFailureCategory | null;
}): AnalysisFailureCategory {
  // A cancelled/expired attempt must not inherit an earlier retry's failure.
  if (task.status === "Cancelled")
    return task.failure_category === "timeout" ? "timeout" : "cancelled";
  if (task.failure_reason === "timed out") return "timeout";
  return task.failure_category ?? "internal";
}
/**
 * The same input and settings would fail this way again. Every other category has a cause
 * outside the analyzer identity, such as a revoked requester or an unavailable service.
 */
export function isReproducibleFailure(category: AnalysisFailureCategory): boolean {
  return category === "invalid_input" || category === "untrustworthy_alignment";
}
/** Compatibility projection: frozen MediaAnalysis 1.0/1.1 documents keep five codes. */
export function legacyAnalysisFailure(
  category: AnalysisFailureCategory,
  retryable?: boolean,
): Extract<AnalysisSection, { status: "failed" }>["failure"] {
  const detail = failureDetail(category);
  const reasons = {
    invalid_input: "Analysis input is invalid.",
    unsupported: "This analysis is unsupported.",
    timeout: "Analysis timed out.",
    unavailable: "Analyzer is unavailable.",
    internal: "Analysis failed.",
  } as const;
  return {
    code: detail.code,
    reason: reasons[detail.code],
    retryable: retryable ?? detail.retryable,
  };
}
