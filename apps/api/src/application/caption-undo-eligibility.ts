/** One stored caption receipt of the requesting actor, as the eligibility rule sees it. */
export interface CaptionUndoCandidate {
  id: string;
  status: string;
  resultSha256: string | null;
  createdAt: Date;
}

/** The caller-specific undo answer, bound to the Timeline revision it was computed for. */
export interface CaptionUndoTarget {
  stateSha256: string;
  commandId: string | null;
}

/**
 * QA-UIQCI3-2: history is shared, undo is personal. The only command a caller may
 * undo is their newest committed caption command whose result hash is the current
 * Timeline hash. Any other receipt (someone else's, already undone, still admitted,
 * or superseded by a later saved change) would be a stale inverse and is refused.
 * Candidates must already be scoped to the caller, project and Timeline.
 */
export function eligibleCaptionUndo(
  stateSha256: string,
  candidates: readonly CaptionUndoCandidate[],
): CaptionUndoTarget {
  let newest: CaptionUndoCandidate | undefined;
  for (const candidate of candidates) {
    if (candidate.status !== "committed" || candidate.resultSha256 !== stateSha256) continue;
    if (
      !newest ||
      candidate.createdAt.getTime() > newest.createdAt.getTime() ||
      (candidate.createdAt.getTime() === newest.createdAt.getTime() && candidate.id > newest.id)
    )
      newest = candidate;
  }
  return { stateSha256, commandId: newest?.id ?? null };
}
