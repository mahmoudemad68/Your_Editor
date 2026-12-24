/** Closed `code` values of a 409. A 409 can also come without one. */
const conflictCodes = [
  "stale_proposal",
  "request_reused",
  "analysis_unavailable",
  "silence_not_measured",
  "transcript_unavailable",
  "not_undoable",
] as const;
export type SilenceConflictCode = (typeof conflictCodes)[number];
export const isSilenceConflictCode = (value: unknown): value is SilenceConflictCode =>
  conflictCodes.some((code) => code === value);
