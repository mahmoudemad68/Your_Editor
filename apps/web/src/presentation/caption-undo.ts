/** GET …/captions/undo-target: the caller's own undo command for one Timeline revision. */
export interface CaptionUndoTarget {
  stateSha256: string;
  commandId: string | null;
}

/** What the Undo command may do for the revision the editor is showing. */
export type CaptionUndo =
  | { kind: "ready"; commandId: string }
  /** No answer yet for the displayed revision. */
  | { kind: "checking" }
  /** The caller has no caption edit that can be undone at this revision. */
  | { kind: "none" }
  /** The check failed, or answered for a different revision than the one shown. */
  | { kind: "unknown" };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isCaptionUndoTarget(value: unknown): value is CaptionUndoTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { stateSha256, commandId, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    typeof stateSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(stateSha256) &&
    (commandId === null || (typeof commandId === "string" && uuid.test(commandId)))
  );
}

/**
 * QA-UIQCI3-2: the Undo target comes only from the server's caller-specific answer, and
 * only while that answer is for the revision on screen. History order is never used.
 */
export function captionUndo(
  displayedSha256: string | undefined,
  answer: CaptionUndoTarget | "failed" | null,
): CaptionUndo {
  if (answer === null) return { kind: "checking" };
  if (answer === "failed" || !displayedSha256 || answer.stateSha256 !== displayedSha256)
    return { kind: "unknown" };
  return answer.commandId ? { kind: "ready", commandId: answer.commandId } : { kind: "none" };
}
