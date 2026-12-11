"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HistoryPort } from "../../contracts/history-port";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type {
  EditorApi,
  EditorDownload,
  EditorRender,
  EditorTimeline,
} from "../../editor-contract";
import type { JobEventStream } from "../../job-contract";
import type { ApiResult } from "../../project-contract";
import { changedClipIds, videoClips } from "./track-model";
import { editBlockReason, GUARD_REASON, type EditIntent } from "./edit-guard";
import { seconds, secondsToUs, type TimelineClipData } from "./time";

const terminal = (job: EditorRender | null) =>
  job && ["Completed", "Failed", "Cancelled"].includes(job.status);

/** "unloaded" is set by the workspace when a requested timeline could not be read. */
export type SaveState =
  "empty" | "loading" | "unloaded" | "saved" | "unsaved" | "saving" | "conflict" | "offline";

export type Operation = "create" | "trim" | "split" | "render" | "cancel" | "download";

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
  stream,
  history,
  access,
  onBlocked,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api: EditorApi;
  stream: JobEventStream;
  history: HistoryPort | null;
  /** View-level editing limits (view-only role, locked video track), read at call time. */
  access?: () => { readOnly: string | null; trackLocked: boolean; audioTrackLocked?: boolean };
  /** Announces why a requested action did not run. */
  onBlocked?: (reason: string) => void;
}) {
  const [stored, setStored] = useState<EditorTimeline | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [start, setStart] = useState("0"),
    [end, setEnd] = useState("0"),
    [split, setSplit] = useState("0");
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Operation | "reload" | "undo" | "redo" | null>(null);
  const [captionSaving, setCaptionSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [review, setReview] = useState<EditorTimeline | null>(null);
  const [loading, setLoading] = useState(Boolean(initialTimelineId));
  const [job, setJob] = useState<EditorRender | null>(null);
  const [download, setDownload] = useState<EditorDownload | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const [redoDepth, setRedoDepth] = useState(0);
  const [changed, setChanged] = useState<{ ids: Set<string>; source: "ai" | "manual" } | null>(
    null,
  );
  const online = useOnline();
  const active = useRef<AbortController | null>(null);
  const mutating = useRef(false);
  const renderRequest = useRef<string | null>(null);
  const clips = useMemo(() => videoClips(stored), [stored]);
  const clip: TimelineClipData | undefined = clips.find((c) => c.id === selected) ?? clips[0];
  const clipId = clip?.id,
    clipIn = clip?.inPoint,
    clipOut = clip?.outPoint,
    clipStart = clip?.timelineStartUs;
  const running = Boolean(job && !terminal(job));

  /**
   * The single editing guard (edit-guard.ts). Every entry point asks it, and `mutate` and `step`
   * enforce it again, so no path can send an edit the controls would refuse.
   */
  function blockReason(intent: EditIntent): string | null {
    const limits = access?.() ?? { readOnly: null, trackLocked: false };
    return editBlockReason(intent, {
      ...limits,
      conflict,
      online,
      running,
      captionSaving,
      busy: busy || mutating.current,
    });
  }

  /** Returns true when `intent` may run; otherwise announces the reason. */
  function allow(intent: EditIntent): boolean {
    const reason = blockReason(intent);
    if (!reason) return true;
    if (reason === GUARD_REASON.offline) setError(reason);
    else onBlocked?.(reason);
    return false;
  }

  const clearProtected = useCallback(() => {
    setStored(null);
    setJob(null);
    setDownload(null);
    setReview(null);
    setConflict(false);
    setChanged(null);
    setUndoDepth(0);
    setRedoDepth(0);
  }, []);

  const accept = useCallback(
    <T>(result: ApiResult<T>): T | null => {
      if (result.ok) return result.data;
      setError(result.message);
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
      if (purpose === "replace") {
        setError(null);
        setDownload(null);
      }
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

  useEffect(() => {
    if (!job || terminal(job)) return;
    const controller = new AbortController();
    const jobId = job.jobId;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const result = await api.job(projectId, jobId, controller.signal);
      if (controller.signal.aborted) return;
      const next = accept(result);
      if (next) setJob(next);
      if (!next || !terminal(next)) timer = setTimeout(() => void refresh(), 1500);
    };
    timer = setTimeout(() => void refresh(), 500);
    const stop = stream.subscribe(projectId, {
      // After a transport gap, reconcile with the persisted job status instead of guessing.
      reconcile: () => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), 0);
      },
      event: (event) => {
        if (event.jobId === jobId && event.kind === "progress") setProgress(event.percentage);
      },
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
      stop();
    };
  }, [api, projectId, job?.jobId, job?.status, accept, stream]);

  /**
   * A new saved state replaces the old one; a finished export of the old state is no longer
   * current. A queued or rendering export stays tracked (the guard refuses edits while one runs,
   * so this only matters if the server changed the state anyway).
   */
  const onSaved = useCallback((next: EditorTimeline) => {
    setStored((previous) => {
      const ids = changedClipIds(previous, next);
      setChanged(ids.size ? { ids, source: "manual" } : null);
      return next;
    });
    setConflict(false);
    setDownload(null);
    setJob((current) => (current && !terminal(current) ? current : null));
    renderRequest.current = null;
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
      } else if (operation === "render" && stored) {
        renderRequest.current ??= `req_${crypto.randomUUID().replace(/-/g, "")}`;
        const next = take(
          await api.render(
            projectId,
            stored.timeline.id,
            stored.stateSha256,
            renderRequest.current,
            controller.signal,
          ),
        );
        if (!controller.signal.aborted && next) {
          setJob(next);
          setDownload(null);
          setProgress(null);
          renderRequest.current = null;
          applied = true;
        }
      } else if (operation === "cancel" && job) {
        const next = take(await api.cancel(projectId, job.jobId, controller.signal));
        if (!controller.signal.aborted && next) {
          setJob(next);
          applied = true;
        }
      } else if (operation === "download" && job?.status === "Completed") {
        const next = take(await api.download(projectId, job.jobId, controller.signal));
        if (!controller.signal.aborted && next) {
          setDownload(next);
          applied = true;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : "The edit could not be completed.");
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
        setError(outcome.message);
        return null;
      case "unauthenticated":
      case "forbidden":
      case "not-found":
        setError(outcome.message);
        clearProtected();
        return null;
      default:
        setError(outcome.message);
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
    intent: "caption" | "panel" | "audio",
    action: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | null> {
    if (!allow(intent)) return null;
    mutating.current = true;
    const current = new AbortController();
    active.current = current;
    setBusy(true);
    setCaptionSaving(intent === "caption");
    try {
      return await action(current.signal);
    } finally {
      mutating.current = false;
      setBusy(false);
      setCaptionSaving(false);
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
    setDownload(null);
    setJob((current) => (current && !terminal(current) ? current : null));
    renderRequest.current = null;
    const ids = changedClipIds(before, next);
    setChanged(ids.size ? { ids, source } : null);
    if (next.stateSha256 !== before.stateSha256) {
      setUndoDepth(1);
      setRedoDepth(0);
    }
    return true;
  }

  const savedStart = clip ? seconds(clip.timelineStartUs) : null;
  const savedEnd = clip
    ? seconds(String(BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint)))
    : null;
  const draft = Boolean(clip && (start !== savedStart || end !== savedEnd));

  const saveState: SaveState = !stored
    ? loading
      ? "loading"
      : "empty"
    : conflict
      ? "conflict"
      : !online
        ? "offline"
        : (busy && pending !== null && pending !== "download" && pending !== "reload") ||
            captionSaving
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
    error,
    setError,
    busy,
    setBusy,
    pending,
    job,
    download,
    progress,
    running,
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
  };
}

export type EditorController = ReturnType<typeof useEditorController>;
