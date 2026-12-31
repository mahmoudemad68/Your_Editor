/**
 * One rule for every editor entry point (keyboard S, [ ], Enter, context menu, buttons, pointer
 * drag, undo/redo, captions, render). It carries the original manual editor's disable conditions
 * (`busy || running` on every edit control, captions included, and conflict/offline from the
 * saved-state rules) plus the workspace's view-only and track-lock rules.
 */
export type EditIntent =
  /** Changes only the local trim/split draft fields (`[`, `]`, drag, typing). */
  | "draft"
  | "create"
  | "trim"
  | "split"
  | "render"
  /** Undo or redo of the saved timeline. */
  | "history"
  | "caption"
  | "panel"
  | "audio"
  /** Confirm or undo reviewed silence cuts. */
  | "silence"
  /** Start an agent run on the saved timeline. It can change every clip. */
  | "run"
  | "cancel"
  | "download"
  | "reload";

export interface EditGuardState {
  /** Reason when the viewer has view access only. */
  readOnly: string | null;
  /** The video track is locked in this view. */
  trackLocked: boolean;
  /** The audio track is locked in this view. */
  audioTrackLocked?: boolean;
  conflict: boolean;
  online: boolean;
  /** An export of the saved timeline is queued or rendering. */
  running: boolean;
  /** A caption change is being saved. */
  captionSaving: boolean;
  /** The trim fields hold values that are not saved. A silence edit moves the clip and resets
   * them, and a run opens another page. */
  trimDraft?: boolean;
  /** Any other request is in flight (an edit, a reload, undo/redo, render, cancel). */
  busy: boolean;
}

export const GUARD_REASON = {
  conflict: "Resolve the conflict before editing.",
  offline: "You are offline. Your draft stays on this page and was not saved.",
  locked: "The video track is locked.",
  audioLocked: "The audio track is locked.",
  running: "An export is rendering. Wait for it to finish, or cancel it, before editing.",
  caption: "A caption change is being saved. Wait for it to finish.",
  busy: "Wait for the current operation to finish.",
  trimDraft:
    "You have an unsaved trim draft that this edit would discard. Apply the trim in the Inspector, or restore its saved values, first.",
} as const;

const SAVES = new Set<EditIntent>([
  "create",
  "trim",
  "split",
  "render",
  "history",
  "caption",
  "panel",
  "audio",
  "silence",
  "run",
]);
const CHANGES_TIMELINE = new Set<EditIntent>([
  "draft",
  "create",
  "trim",
  "split",
  "history",
  "caption",
  "panel",
  "audio",
  "silence",
  "run",
]);
const CLIP_EDITS = new Set<EditIntent>(["draft", "trim", "split", "panel", "silence", "run"]);

/** Why `intent` cannot run now, or null when it can. The first matching reason wins. */
export function editBlockReason(intent: EditIntent, state: EditGuardState): string | null {
  if (state.readOnly && (SAVES.has(intent) || intent === "draft" || intent === "cancel"))
    return state.readOnly;
  if (state.trackLocked && CLIP_EDITS.has(intent)) return GUARD_REASON.locked;
  if (state.audioTrackLocked && intent === "audio") return GUARD_REASON.audioLocked;
  if (state.conflict && SAVES.has(intent)) return GUARD_REASON.conflict;
  if (!state.online && SAVES.has(intent)) return GUARD_REASON.offline;
  // A running export keeps its job tracked: nothing may replace the saved state under it.
  if (state.running && (CHANGES_TIMELINE.has(intent) || intent === "render"))
    return GUARD_REASON.running;
  if (state.captionSaving) return GUARD_REASON.caption;
  if (state.busy) return GUARD_REASON.busy;
  if (state.trimDraft && (intent === "silence" || intent === "run")) return GUARD_REASON.trimDraft;
  return null;
}
