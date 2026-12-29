"use client";

import type { Language } from "../contracts/locale";
import { usePreferences } from "./preferences-provider";
import { localizeEditorError } from "./editor/capability-copy";
import { contentLanguage } from "./text/content-language";
import { useEditorCopy, type EditorCopyKey } from "./editor/copy";

import { useEffect, useId, useRef, useState } from "react";
import { isDemoIdentifier } from "../contracts/workspace-mode";
import type { CaptionStyle, EditorTimeline } from "../editor-contract";
import type { ApiResult } from "../project-contract";
import { request } from "./browser-project-api";
import {
  CaptionStyleFields,
  initialCaptionStyle,
  validCaptionColors,
} from "./editor/panels/caption-style";
import { panelNote } from "./editor/panels/panel-ui";
import { Button } from "./ui/button";
import {
  captionUndo,
  isCaptionUndoTarget,
  type CaptionUndo,
  type CaptionUndoTarget,
} from "./caption-undo";

/** A UUIDv7 that identifies one request, so the server can recognise a repeat of it. */
export const requestIdentity = () => {
  const stamp = Date.now().toString(16).padStart(12, "0"),
    r = crypto.randomUUID().replaceAll("-", "");
  return `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${r.slice(13, 16)}-${r.slice(16, 20)}-${r.slice(20)}`;
};
type Api = <T>(url: string, options?: RequestInit) => Promise<ApiResult<T>>;
type Operation = "add" | "style" | "undo";
const captionNoticeKeys = {
  add: "Source-bound captions saved.",
  style: "Caption style saved.",
  undo: "Caption edit undone.",
} as const satisfies Record<Operation, EditorCopyKey>;
type CaptionNoticeKey = (typeof captionNoticeKeys)[Operation];
const undoReasonKeys = {
  checking: "Checking whether you have a caption edit to undo…",
  none: "You have no caption edit to undo here. Undo works on your own latest caption edit until another change is saved.",
  unknown:
    "Caption undo could not be checked for this version. Reload the saved timeline to try again.",
} as const satisfies Record<Exclude<CaptionUndo["kind"], "ready">, EditorCopyKey>;
type UndoReasonKey = (typeof undoReasonKeys)[keyof typeof undoReasonKeys];
/** How long a new message stays in its announcer region. The visible text is the lasting copy. */
const ANNOUNCEMENT_MS = 7_000;

interface CaptionControlOptions {
  projectId: string;
  stored: EditorTimeline | null;
  assetId: string | null;
  disabled: boolean;
  onSaved: (value: EditorTimeline) => void;
  onUnavailable?: () => void;
  onFailure?: (status: number) => void;
  onBusyChange?: (busy: boolean) => void;
  run?: (action: (signal: AbortSignal) => Promise<void>) => Promise<void | null>;
  api?: Api;
}

/** One live caption command path for the Inspector and Captions panel. */
export function useCaptionControls({
  projectId,
  stored,
  assetId,
  disabled,
  onSaved,
  onUnavailable,
  onBusyChange,
  onFailure,
  run,
  api = request,
}: CaptionControlOptions) {
  const existing = stored?.timeline.captionsV1?.find((track) => track.assetId === assetId);
  const [busy, setBusy] = useState(false);
  // Each message is a new object, so a repeated message is still a new announcement.
  const [error, setError] = useState<{ code: string } | null>(null);
  const [notice, setNotice] = useState<{ key: CaptionNoticeKey } | null>(null);
  const savedStyle = { ...initialCaptionStyle(stored), ...existing?.style };
  const styleKey = JSON.stringify([
    projectId,
    stored?.timeline.id,
    assetId,
    existing?.id,
    existing ? savedStyle : null,
  ]);
  const [draft, setDraft] = useState<{ key: string; style: CaptionStyle } | null>(null);
  // Timeline writes can replace the caption track object without changing its saved style.
  if (draft && draft.key !== styleKey) setDraft(null);
  const style = draft?.key === styleKey ? draft.style : savedStyle;
  const dirty = JSON.stringify(style) !== JSON.stringify(savedStyle);
  const setStyle = (value: CaptionStyle) => setDraft({ key: styleKey, style: value });
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const isolated =
    !stored || !assetId || [projectId, stored.timeline.id, assetId].some(isDemoIdentifier);
  const blocked = disabled || busy || isolated;
  // QA-UIQCI3-2: history is shared, undo is personal. Ask the server which of the
  // caller's own commands (if any) can be undone at the revision on screen.
  const timelineId = stored?.timeline.id;
  const shownSha256 = stored?.stateSha256;
  const [undoRefresh, setUndoRefresh] = useState(0);
  const undoKey = isolated || !timelineId ? null : `${timelineId}/${shownSha256}/${undoRefresh}`;
  const [undoAnswer, setUndoAnswer] = useState<{
    key: string;
    value: CaptionUndoTarget | "failed";
  } | null>(null);
  // Callers may pass a new api function each render; the check follows the revision only.
  const undoApi = useRef(api);
  undoApi.current = api;
  useEffect(() => {
    if (!undoKey || !timelineId) return;
    const controller = new AbortController();
    const path = `/api/projects/${encodeURIComponent(projectId)}/editor/${encodeURIComponent(timelineId)}/captions/undo-target`;
    void (async () => {
      let value: CaptionUndoTarget | "failed" = "failed";
      try {
        const result = await undoApi.current<unknown>(path, { signal: controller.signal });
        if (result.ok && isCaptionUndoTarget(result.data)) value = result.data;
      } catch {
        // An unreachable check leaves Undo unavailable; it never guesses a target.
      }
      if (!controller.signal.aborted) setUndoAnswer({ key: undoKey, value });
    })();
    return () => controller.abort();
  }, [projectId, timelineId, undoKey]);
  const undo = captionUndo(shownSha256, undoAnswer?.key === undoKey ? undoAnswer.value : null);
  const undoCommand = undo.kind === "ready" ? undo.commandId : null;
  // A copy key, not text: the form renders it in the current interface language.
  const undoReason: UndoReasonKey | null =
    undo.kind === "ready" || isolated ? null : undoReasonKeys[undo.kind];
  async function edit(operation: Operation) {
    if (blocked || active.current) return;
    if (operation === "undo" && !undoCommand) return;
    if (operation === "add" && existing) return;
    if (operation === "style" && (!existing || !dirty)) return;
    if (operation !== "undo" && !validCaptionColors(style)) return;
    const timelinePath = `/api/projects/${encodeURIComponent(projectId)}/editor/${encodeURIComponent(stored.timeline.id)}`;
    const base = `${timelinePath}/captions`;
    const controller = new AbortController();
    active.current = controller;
    async function submit(signal: AbortSignal) {
      const take = <T,>(result: ApiResult<T>, source = false): T => {
        if (!result.ok) {
          if (!signal.aborted) {
            onFailure?.(result.status);
            if ([401, 403, 404].includes(result.status) && !(source && result.status === 404))
              onUnavailable?.();
          }
          throw new Error(result.message);
        }
        return result.data;
      };
      if (!stored || !assetId) return;
      setBusy(true);
      onBusyChange?.(true);
      setError(null);
      setNotice(null);
      try {
        let path = base;
        let body: object;
        if (operation === "add") {
          const source = take(
            await api<{ assetId: string; sourceSha256: string; analysisSha256: string }>(
              `${base}/sources/${encodeURIComponent(assetId)}`,
              { signal },
            ),
            true,
          );
          body = {
            ...source,
            stateSha256: stored.stateSha256,
            requestId: requestIdentity(),
            style,
          };
        } else if (operation === "style" && existing) {
          path += `/${encodeURIComponent(existing.id)}/style`;
          body = { stateSha256: stored.stateSha256, requestId: requestIdentity(), style };
        } else {
          if (!undoCommand) throw new Error("No caption command is available to undo.");
          path += `/${encodeURIComponent(undoCommand)}/undo`;
          body = { stateSha256: stored.stateSha256 };
        }
        if (signal.aborted) return;
        const result = await api<EditorTimeline>(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal,
        });
        if (signal.aborted) return;
        if (operation === "undo" && !result.ok && result.status === 409) {
          // A caption receipt can be stale even when the editor has the current timeline.
          // Re-check eligibility so the next Undo is a fresh, informed action.
          setUndoRefresh((n) => n + 1);
          const current = await api<EditorTimeline>(timelinePath, { signal });
          if (signal.aborted) return;
          if (current.ok && current.data.stateSha256 === stored.stateSha256) {
            setError({ code: "This caption edit can no longer be undone." });
            return;
          }
          if (!current.ok && [401, 403, 404].includes(current.status)) take(current);
        }
        onSaved(take(result));
        if (operation === "style") setDraft(null);
        // Re-check the caller's undo target even when the revision hash stays the same.
        setUndoRefresh((n) => n + 1);
        setNotice({ key: captionNoticeKeys[operation] });
      } catch (failure) {
        if (!signal.aborted)
          setError({
            code:
              failure instanceof Error
                ? failure.message
                : "The caption edit could not be completed.",
          });
      } finally {
        setBusy(false);
        onBusyChange?.(false);
      }
    }
    try {
      if (run) await run(submit);
      else await submit(controller.signal);
    } finally {
      active.current = null;
    }
  }

  return {
    existing,
    busy,
    error,
    notice,
    style,
    setStyle,
    edit,
    /** A style change that is not saved yet. */
    dirty,
    blocked,
    /** Undo needs the caller's own eligible command for the revision on screen. */
    undoReady: undoCommand !== null,
    undoReason,
  };
}

export type LiveCaptionControls = ReturnType<typeof useCaptionControls>;

/**
 * Text for a short-lived announcer region (QA-FUQF12-1). A new `event` announces `text` once.
 * A language switch or `ANNOUNCEMENT_MS` empties the region, and assistive technology does not
 * announce a removal, so a switch never repeats a message. The visible text stays accessible.
 */
export function useAnnouncement(event: object | null, text: string | null, language: Language) {
  const [announcement, setAnnouncement] = useState({
    event,
    language,
    text: null as string | null,
  });
  if (announcement.event !== event || announcement.language !== language)
    setAnnouncement({ event, language, text: announcement.event !== event ? text : null });
  useEffect(() => {
    if (!announcement.text) return;
    const timer = setTimeout(
      () =>
        setAnnouncement((current) =>
          current === announcement ? { ...current, text: null } : current,
        ),
      ANNOUNCEMENT_MS,
    );
    return () => clearTimeout(timer);
  }, [announcement]);
  return announcement.text;
}

export function CaptionControlsForm({
  controls,
  reason,
}: {
  controls: LiveCaptionControls;
  reason?: string | null;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const { existing, busy, blocked, error, notice, style, setStyle, edit, dirty, undoReady } =
    controls;
  const count = existing?.blocks.length;
  const countText = count === undefined ? "" : copyText("{count} saved caption blocks", { count });
  const noticeText = notice ? copyText(notice.key) : null;
  const errorText = error ? localizeEditorError(error.code, language) : null;
  const undoReason = controls.undoReason ? copyText(controls.undoReason) : null;
  const status = useAnnouncement(
    notice,
    noticeText && `${noticeText} ${countText}`.trim(),
    language,
  );
  const alert = useAnnouncement(error, errorText, language);
  const invalid = !validCaptionColors(style);
  const reasonId = useId();
  const undoReasonId = useId();
  const styleHintId = useId();
  // QA-UIB3R-1: every disabled command names its reason, visibly and as its description.
  const describedBy = reason ? reasonId : undefined;
  const showUndoReason = Boolean(undoReason) && !blocked;
  const undoDescribedBy =
    [describedBy, showUndoReason ? undoReasonId : undefined].filter(Boolean).join(" ") || undefined;
  const showStyleHint = Boolean(existing) && !blocked && !dirty;
  // A command can become unavailable after it finishes, too. Keep the focused button mounted
  // and focusable, and let edit() enforce the same availability rules at activation time.
  const addUnavailable = blocked || invalid || Boolean(existing);
  const styleUnavailable = blocked || invalid || !existing || !dirty;
  const undoUnavailable = blocked || !undoReady;
  return (
    <section
      aria-label={copyText("Word-synchronized captions")}
      aria-busy={busy || undefined}
      className="grid gap-ui-12"
    >
      <p className={panelNote} dir="auto">
        {copyText(
          "Captions follow retained source content and require completed Small speech analysis.",
        )}
      </p>
      {reason ? (
        <p id={reasonId} className="ui-caption text-status-warning-text">
          {reason}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-ui-8">
        <Button
          size="sm"
          aria-disabled={addUnavailable || undefined}
          tabIndex={addUnavailable && !busy ? -1 : undefined}
          aria-describedby={describedBy}
          onClick={() => void edit("add")}
        >
          {copyText("Add word-synchronized captions")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          aria-disabled={styleUnavailable || undefined}
          tabIndex={styleUnavailable && !busy && !showStyleHint ? -1 : undefined}
          aria-describedby={showStyleHint ? styleHintId : describedBy}
          onClick={() => void edit("style")}
        >
          {copyText("Update caption style")}
        </Button>
        <Button
          size="sm"
          aria-disabled={undoUnavailable || undefined}
          tabIndex={undoUnavailable && !busy ? -1 : undefined}
          aria-describedby={undoDescribedBy}
          onClick={() => void edit("undo")}
        >
          {copyText("Undo last caption edit")}
        </Button>
      </div>
      {showStyleHint ? (
        <p id={styleHintId} className={panelNote} dir="auto">
          {copyText("Change a style setting to enable this update.")}
        </p>
      ) : null}
      {/* Not a live region: it describes the Undo button and is read with it (QA-UIB3R-1). */}
      {showUndoReason ? (
        <p id={undoReasonId} className={panelNote} dir="auto" data-caption-undo-reason="">
          {undoReason}
        </p>
      ) : null}
      {/* Announcers: the status region stays mounted; an inserted alert is announced on insertion. */}
      <p role="status" className="sr-only" dir="auto" lang={language}>
        {status ?? ""}
      </p>
      {alert ? (
        <p role="alert" className="sr-only" dir="auto" lang={language}>
          {alert}
        </p>
      ) : null}
      <p className={panelNote} dir="auto" data-caption-id={existing?.id}>
        {noticeText ? (
          <>
            <bdi dir="auto" lang={contentLanguage(noticeText)}>
              {noticeText}
            </bdi>{" "}
          </>
        ) : null}
        {countText}
      </p>
      {errorText ? (
        <p className="ui-caption text-status-danger-text">
          <bdi dir="auto" lang={contentLanguage(errorText)}>
            {errorText}
          </bdi>
        </p>
      ) : null}
      <CaptionStyleFields style={style} onChange={setStyle} disabled={blocked} />
    </section>
  );
}

export function CaptionControls(options: CaptionControlOptions) {
  const controls = useCaptionControls(options);
  return <CaptionControlsForm controls={controls} />;
}
