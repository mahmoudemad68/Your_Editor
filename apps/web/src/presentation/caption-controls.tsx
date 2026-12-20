"use client";

import type { Language } from "../contracts/locale";
import { usePreferences, usePreferenceStore } from "./preferences-provider";
import { localizeEditorError } from "./editor/capability-copy";
import { contentLanguage } from "./text/content-language";
import { editorCopyFor, useEditorCopy, type EditorCopyKey } from "./editor/copy";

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

const uuid = () => {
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
  const preferences = usePreferenceStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; announcedIn: Language } | null>(null);
  const [notice, setNotice] = useState<{ key: CaptionNoticeKey; announcedIn: Language } | null>(
    null,
  );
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
  const setStyle = (value: CaptionStyle) => setDraft({ key: styleKey, style: value });
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const isolated =
    !stored || !assetId || [projectId, stored.timeline.id, assetId].some(isDemoIdentifier);
  async function edit(operation: Operation) {
    if (disabled || isolated || active.current) return;
    if (operation === "add" && existing) return;
    if (operation === "style" && !existing) return;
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
          body = { ...source, stateSha256: stored.stateSha256, requestId: uuid(), style };
        } else if (operation === "style" && existing) {
          path += `/${encodeURIComponent(existing.id)}/style`;
          body = { stateSha256: stored.stateSha256, requestId: uuid(), style };
        } else {
          const history = take(
            await api<{ id: string; status: string }[]>(`${base}/history`, { signal }),
          );
          const last = history.find((item) => item.status === "committed");
          if (!last) throw new Error("No caption command is available to undo.");
          path += `/${encodeURIComponent(last.id)}/undo`;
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
          const current = await api<EditorTimeline>(timelinePath, { signal });
          if (signal.aborted) return;
          if (current.ok && current.data.stateSha256 === stored.stateSha256) {
            setError({
              code: "This caption edit can no longer be undone.",
              announcedIn: preferences.getSnapshot().language,
            });
            return;
          }
          if (!current.ok && [401, 403, 404].includes(current.status)) take(current);
        }
        onSaved(take(result));
        setNotice({
          key: captionNoticeKeys[operation],
          announcedIn: preferences.getSnapshot().language,
        });
      } catch (failure) {
        if (!signal.aborted)
          setError({
            code:
              failure instanceof Error
                ? failure.message
                : "The caption edit could not be completed.",
            announcedIn: preferences.getSnapshot().language,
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
    dirty: draft?.key === styleKey && JSON.stringify(draft.style) !== JSON.stringify(savedStyle),
    blocked: disabled || busy || isolated,
  };
}

export type LiveCaptionControls = ReturnType<typeof useCaptionControls>;

export function CaptionControlsForm({
  controls,
  reason,
}: {
  controls: LiveCaptionControls;
  reason?: string | null;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const { existing, busy, blocked, error, notice, style, setStyle, edit } = controls;
  const count = existing?.blocks.length;
  const [announcedCount, setAnnouncedCount] = useState({ count, language });
  if (announcedCount.count !== count) setAnnouncedCount({ count, language });
  const noticeText = notice ? copyText(notice.key) : null;
  const errorText = error ? localizeEditorError(error.code, language) : null;
  const invalid = !validCaptionColors(style);
  const reasonId = useId();
  // QA-UIB3R-1: every disabled command names its reason, visibly and as its description.
  const describedBy = reason ? reasonId : undefined;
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
          disabled={blocked || invalid || Boolean(existing)}
          aria-describedby={describedBy}
          onClick={() => void edit("add")}
        >
          {copyText("Add word-synchronized captions")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={blocked || invalid || !existing}
          aria-describedby={describedBy}
          onClick={() => void edit("style")}
        >
          {copyText("Update caption style")}
        </Button>
        <Button
          size="sm"
          disabled={blocked}
          aria-describedby={describedBy}
          onClick={() => void edit("undo")}
        >
          {copyText("Undo last caption edit")}
        </Button>
      </div>
      {/* Keep live-region text stable while the visible feedback follows the interface language. */}
      <p role="status" className="sr-only" dir="auto">
        {notice ? (
          <bdi lang={notice.announcedIn}>{editorCopyFor(notice.announcedIn)(notice.key)}</bdi>
        ) : null}
        {notice && count !== undefined ? " " : null}
        {announcedCount.count !== undefined ? (
          <bdi lang={announcedCount.language}>
            {editorCopyFor(announcedCount.language)("{count} saved caption blocks", {
              count: announcedCount.count,
            })}
          </bdi>
        ) : null}
      </p>
      <p aria-hidden="true" className={panelNote} dir="auto" data-caption-id={existing?.id}>
        {noticeText ? (
          <>
            <bdi dir="auto" lang={contentLanguage(noticeText)}>
              {noticeText}
            </bdi>{" "}
          </>
        ) : null}
        {count === undefined ? "" : copyText("{count} saved caption blocks", { count })}
      </p>
      {error ? (
        <p role="alert" className="sr-only" dir="auto" lang={error.announcedIn}>
          {localizeEditorError(error.code, error.announcedIn)}
        </p>
      ) : null}
      {errorText ? (
        <p aria-hidden="true" className="ui-caption text-status-danger-text">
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
