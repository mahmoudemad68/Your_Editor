"use client";
import { usePreferences } from "../preferences-provider";
import { localizeEditorError } from "./capability-copy";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HistoryPort } from "../../contracts/history-port";
import type {
  CapabilityMessageParameters,
  CapabilityOutcome,
} from "../../contracts/capability-outcome";
import type { EditorApi, EditorTimeline } from "../../editor-contract";
import type { ApiResult } from "../../project-contract";
import type { RenderState } from "../export/export-model";
import { changedClipIds, videoClips } from "./track-model";
import { useEditorCopy, type EditorCopyKey } from "./copy";
import { editBlockReason, GUARD_REASON, type EditIntent } from "./edit-guard";
import { seconds, secondsToUs, type TimelineClipData } from "./time";
import { useSavedVersion } from "./use-saved-version";

/** "unloaded" is set by the workspace when a requested timeline could not be read. */
export type SaveState =
  "empty" | "loading" | "unloaded" | "saved" | "unsaved" | "saving" | "conflict" | "offline";

/** Saved-timeline edits. Rendering goes through the export flow (`presentation/export`). */
export type Operation = "create" | "trim" | "split";

type EditorIssue =
  { key: EditorCopyKey } | { code: string; parameters?: CapabilityMessageParameters };

function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setOnline(window.navigator.onLine !== false);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/**
 * Saved-timeline editing state for the editor workspace. It keeps the original manual editor's
 * rules: every edit sends the saved state hash (compare-and-swap) and canonical integer
 * microseconds; a response only counts once the server returns the new saved state; drafts in
 * the numeric fields survive reloads that do not change the selected clip; a denied read clears
 * protected content; and a conflict keeps the local draft until the user reviews or reloads.
 */
export function useEditorController({
  projectId,
  mediaId,
  initialTimelineId,
  api,
  history,
  access,
  onBlocked,
  onClearProtected,
  onNewVersion,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api: EditorApi;
  history: HistoryPort | null;
  /** View-level editing limits (view-only role, locked video track), read at call time. */
  access?: () => { readOnly: string | null; trackLocked: boolean; audioTrackLocked?: boolean };
  /** Announces why a requested action did not run. */
  onBlocked?: (reason: string) => void;
  /** Lets the workspace measure the mounted layout before protected content is removed. */
  onClearProtected?: () => void;
  /**
   * Follows the saved timeline when set, and runs after a version saved elsewhere replaced the one
   * on screen.
   */
  onNewVersion?: () => void;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const [stored, setStored] = useState<EditorTimeline | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [start, setStart] = useState("0"),
    [end, setEnd] = useState("0"),
    [split, setSplit] = useState("0");
  const [issue, setError] = useState<EditorIssue | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Operation | "reload" | "undo" | "redo" | "silence" | null>(
    null,
  );
  const [captionSaving, setCaptionSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [review, setReview] = useState<EditorTimeline | null>(null);
  const [loading, setLoading] = useState(Boolean(initialTimelineId));
  const [renderState, setRenderState] = useState<RenderState>("idle");
  const currentRenderState = useRef(renderState);
  const onRenderStateChange = useCallback((state: RenderState) => {
    currentRenderState.current = state;
    setRenderState(state);
  }, []);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [changed, setChanged] = useState<{ ids: Set<string>; source: "ai" | "manual" } | null>(
    null,
  );
  const online = useOnline();
  const active = useRef<AbortController | null>(null);
  const mutating = useRef(false);
  const clips = useMemo(() => videoClips(stored), [stored]);
  const clip: TimelineClipData | undefined = clips.find((c) => c.id === selected) ?? clips[0];
  const clipId = clip?.id,
    clipIn = clip?.inPoint,
    clipOut = clip?.outPoint,
    clipStart = clip?.timelineStartUs;
  const savedStart = clip ? seconds(clip.timelineStartUs) : null;
  const savedEnd = clip
    ? seconds(String(BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint)))
    : null;
  const draft = Boolean(clip && (start !== savedStart || end !== savedEnd));

  /**
   * The single editing guard (edit-guard.ts). Every entry point asks it, and `mutate` and `step`
   * enforce it again, so no path can send an edit the controls would refuse.
   */
  function blockReason(intent: EditIntent, state = renderState): string | null {
    const limits = access?.() ?? { readOnly: null, trackLocked: false };
    return editBlockReason(intent, {
      ...limits,
      conflict,
      online,
      running: state === "active",
      captionSaving,
      trimDraft: draft,
      busy: busy || mutating.current || state === "admitting",
    });
  }

  /** Returns true when `intent` may run; otherwise announces the reason. */
  function allow(intent: EditIntent): boolean {
    const reason = blockReason(intent, currentRenderState.current);
    if (!reason) return true;
    if (reason === GUARD_REASON.offline) setError({ key: reason });
    else onBlocked?.(reason);
    return false;
  }

  const clearProtected = useCallback(() => {
    onClearProtected?.();
    setStored(null);
    setReview(null);
    setConflict(false);
    setChanged(null);
    setUndoDepth(0);
    setRedoDepth(0);
  }, [onClearProtected]);

  const accept = useCallback(
    <T>(result: ApiResult<T>): T | null => {
      if (result.ok) return result.data;
      setError({ code: result.message });
      if (result.status === 409 || result.status === 412) setConflict(true);
      if ([401, 403, 404].includes(result.status)) clearProtected();
      return null;
    },
    [clearProtected],
  );

  const load = useCallback(
    async (id: string, purpose: "replace" | "review" = "replace") => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setPending("reload");
      if (purpose === "replace") setError(null);
      const result = await api.read(projectId, id, controller.signal);
      if (!controller.signal.aborted) {
        const next = accept(result);
        if (next && purpose === "review") setReview(next);
        if (next && purpose === "replace") {
          setStored(next);
          setConflict(false);
          setReview(null);
        }
        setBusy(false);
        setPending(null);
        setLoading(false);
      }
    },
    [accept, api, projectId],
  );

  useEffect(() => {
    if (initialTimelineId) void load(initialTimelineId);
    else setLoading(false);
    return () => active.current?.abort();
  }, [initialTimelineId, load]);

  // Initialize a changed clip before paint, so a late passive effect cannot erase user input.
  useLayoutEffect(() => {
    if (!clipId || clipIn === undefined || clipOut === undefined || clipStart === undefined) return;
    const a = BigInt(clipStart),
      b = a + BigInt(clipOut) - BigInt(clipIn);
    setStart(seconds(String(a)));
    setEnd(seconds(String(b)));
    setSplit(seconds(String((a + b) / 2n)));
  }, [clipId, clipIn, clipOut, clipStart]);

  /**
   * A new saved state replaces the old one. The export flow keeps its own job and the snapshot it
   * rendered, and the guard refuses edits while an export is queued or rendering.
   */
  const onSaved = useCallback((next: EditorTimeline) => {
    setStored((previous) => {
      const ids = changedClipIds(previous, next);
      setChanged(ids.size ? { ids, source: "manual" } : null);
      return next;
    });
    setConflict(false);
  }, []);

  async function mutate(
    operation: Operation,
    options?: { media?: string; clip?: TimelineClipData; atUs?: string },
  ): Promise<boolean> {
    if (!allow(operation)) return false;
    const source = options?.media ?? mediaId;
    const target = options?.clip ?? clip;
    mutating.current = true;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setPending(operation);
    setError(null);
    let applied = false;
    const take = <T>(result: ApiResult<T>) => (controller.signal.aborted ? null : accept(result));
    try {
      if (operation === "create" && source) {
        const next = take(await api.create(projectId, source, controller.signal));
        if (controller.signal.aborted) return false;
        if (next) {
          setStored(next);
          applied = true;
          const url = new URL(window.location.href);
          url.searchParams.set("timeline", next.timeline.id);
          window.history.replaceState(null, "", url);
        }
      } else if ((operation === "trim" || operation === "split") && stored && target) {
        const body = {
          stateSha256: stored.stateSha256,
          clipId: target.id,
          ...(operation === "trim"
            ? { startUs: secondsToUs(start), endUs: secondsToUs(end) }
            : { atUs: options?.atUs ?? secondsToUs(split) }),
        };
        const next = take(
          await api.edit(projectId, stored.timeline.id, operation, body, controller.signal),
        );
        if (!controller.signal.aborted && next) {
          onSaved(next);
          setUndoDepth(1);
          setRedoDepth(0);
          applied = true;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(
          error instanceof Error
            ? { code: error.message }
            : { key: "The edit could not be completed." },
        );
      }
    } finally {
      mutating.current = false;
      if (!controller.signal.aborted) {
        setBusy(false);
        setPending(null);
      }
    }
    return applied;
  }

  /** Applies a port outcome that carries a new saved timeline (undo/redo). */
  function acceptOutcome(outcome: CapabilityOutcome<EditorTimeline>): EditorTimeline | null {
    switch (outcome.kind) {
      case "success":
        return outcome.data;
      case "cancelled":
        return null;
      case "conflict":
        setConflict(true);
        setError({ code: outcome.message });
        return null;
      case "unauthenticated":
      case "forbidden":
      case "not-found":
        setError({ code: outcome.message });
        clearProtected();
        return null;
      default:
        setError({
          code: outcome.message,
          ...(outcome.kind === "unavailable" && outcome.parameters
            ? { parameters: outcome.parameters }
            : {}),
        });
        return null;
    }
  }

  async function step(direction: "undo" | "redo"): Promise<boolean> {
    if (!history || !stored) return false;
    const availability =
      direction === "undo" ? history.availability.undoTimeline : history.availability.redoTimeline;
    if (!availability.available || !allow("history")) return false;
    mutating.current = true;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setPending(direction);
    setError(null);
    try {
      const call = direction === "undo" ? history.undoTimeline : history.redoTimeline;
      const outcome = await call(projectId, stored.timeline.id, stored.stateSha256, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return false;
      const next = acceptOutcome(outcome);
      if (!next) return false;
      onSaved(next);
      if (direction === "undo") {
        setUndoDepth(0);
        setRedoDepth(1);
        setChanged(null);
      } else {
        setUndoDepth(1);
        setRedoDepth(0);
      }
      return true;
    } finally {
      mutating.current = false;
      if (!controller.signal.aborted) {
        setBusy(false);
        setPending(null);
      }
    }
  }

  /** Shares the synchronous command lock and cancellation lifetime with timeline edits. */
  async function runPanelAction<T>(
    intent: "caption" | "panel" | "audio" | "silence",
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | null> {
    if (!allow(intent)) return null;
    mutating.current = true;
    const current = new AbortController();
    active.current = current;
    setBusy(true);
    setCaptionSaving(intent === "caption");
    if (intent === "silence") setPending(intent);
    try {
      return await action(current.signal);
    } finally {
      mutating.current = false;
      setBusy(false);
      setCaptionSaving(false);
      if (intent === "silence") setPending(null);
    }
  }

  function onDemoPanelSaved(next: EditorTimeline) {
    if (next.stateSha256 === stored?.stateSha256) return;
    onSaved(next);
    setUndoDepth(1);
    setRedoDepth(0);
  }

  /**
   * Adopts a saved state that changed outside the editor's own commands (a completed demo plan).
   * The new state is read from the editor port, never assumed.
   */
  async function adoptExternalChange(source: "ai"): Promise<boolean> {
    if (!stored) return false;
    const before = stored;
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setBusy(true);
    setPending("reload");
    const result = await api.read(projectId, stored.timeline.id, controller.signal);
    if (controller.signal.aborted) return false;
    const next = accept(result);
    setBusy(false);
    setPending(null);
    if (!next) return false;
    setStored(next);
    setConflict(false);
    const ids = changedClipIds(before, next);
    setChanged(ids.size ? { ids, source } : null);
    if (next.stateSha256 !== before.stateSha256) {
      setUndoDepth(1);
      setRedoDepth(0);
    }
    return true;
  }

  useSavedVersion({
    enabled: Boolean(onNewVersion) && online,
    api,
    projectId,
    timelineId: stored?.timeline.id,
    base: () =>
      busy || mutating.current || captionSaving || renderState === "admitting" ? null : stored,
    onVersion: (saved) => {
      if (saved.stateSha256 === (review ?? stored)?.stateSha256) return;
      // A draft is never overwritten: the preview shows `review` and the user decides.
      if (draft || conflict) {
        setConflict(true);
        setReview(saved);
        return;
      }
      setStored(saved);
      setChanged(null);
      setUndoDepth(0);
      setRedoDepth(0);
      onNewVersion?.();
    },
  });

  const saveState: SaveState = !stored
    ? loading
      ? "loading"
      : "empty"
    : conflict
      ? "conflict"
      : !online
        ? "offline"
        : (busy && pending !== null && pending !== "reload") || captionSaving
          ? "saving"
          : draft
            ? "unsaved"
            : "saved";

  return {
    stored,
    clip,
    clips,
    selected: clip?.id ?? null,
    setSelected,
    start,
    setStart,
    end,
    setEnd,
    split,
    setSplit,
    error: issue
      ? "key" in issue
        ? copyText(issue.key)
        : localizeEditorError(issue.code, language, issue.parameters)
      : null,
    setError,
    busy,
    setBusy,
    pending,
    renderState,
    onRenderStateChange,
    conflict,
    review,
    loading,
    online,
    saveState,
    draft,
    undoDepth,
    redoDepth,
    changed,
    load,
    mutate,
    step,
    runPanelAction,
    onDemoPanelSaved,
    blockReason,
    onSaved,
    clearProtected,
    adoptExternalChange,
    setCaptionSaving,
    onCaptionFailure: (status: number) => {
      if (status === 409 || status === 412) setConflict(true);
    },
    /** The export flow found that the saved state changed: keep the draft, offer a reload. */
    markConflict: () => setConflict(true),
  };
}

export type EditorController = ReturnType<typeof useEditorController>;
