"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { EditorRender, EditorTimeline } from "../../editor-contract";
import { useWorkspace } from "../workspace/workspace-provider";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { exportCopy, type ExportLocale } from "./export-copy";
import { ExportDialog } from "./export-dialog";
import {
  demoDefaults,
  isExportId,
  isTerminalRender,
  rememberSampleCaptions,
  type DemoExportSettings,
  type ExportBlocker,
  type RenderState,
} from "./export-model";
import { RenderActivity } from "./render-activity";

type ExportFlowProps = {
  projectId: string;
  projectName: string;
  timeline: EditorTimeline | null;
  canRender: boolean;
  blockers?: readonly ExportBlocker[];
  locale?: ExportLocale;
  historyHref?: string;
  onHistory?: () => void;
  headingLevel?: 1 | 2;
  onRenderAccepted?: (job: EditorRender) => void;
  /** Notification for an editor whose working copy needs to be reloaded. */
  onConflict?: () => void;
  /** Holds editor edits from admission through the queued or running job. */
  onRenderStateChange?: (state: RenderState) => void;
  trigger?: (open: () => void) => ReactNode;
  /** Optional editor activity drawer slot. Keep its children mounted while tracking. */
  renderActivity?: (activity: ReactNode) => ReactNode;
};

export function ExportFlow({
  projectId,
  projectName,
  timeline,
  canRender,
  blockers = [],
  locale = "en",
  historyHref,
  onHistory,
  headingLevel,
  onRenderAccepted,
  onConflict,
  onRenderStateChange,
  trigger,
  renderActivity,
}: ExportFlowProps) {
  const { mode, exports } = useWorkspace();
  const copy = exportCopy(locale);
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<DemoExportSettings>(demoDefaults);
  const [submission, setSubmission] = useState<{
    job: EditorRender;
    timeline: EditorTimeline;
  } | null>(null);
  const [renderState, setRenderState] = useState<RenderState>("idle");
  const pending = renderState === "admitting";
  const [issue, setIssue] = useState<"conflict" | "unavailable" | "error" | null>(null);
  const [conflictedHash, setConflictedHash] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const idempotency = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => () => request.current?.abort(), []);
  const changeRenderState = useCallback(
    (state: RenderState) => {
      setRenderState(state);
      onRenderStateChange?.(state);
    },
    [onRenderStateChange],
  );
  const trackActiveRender = useCallback(
    (active: boolean) => {
      // A previous receipt can still update while a new admission is in flight.
      if (!request.current) changeRenderState(active ? "active" : "idle");
    },
    [changeRenderState],
  );
  const identityValid =
    isExportId(mode.kind, projectId) &&
    isExportId(mode.kind, timeline?.timeline.id) &&
    timeline?.timeline.projectId === projectId;
  const admission = [
    ...blockers,
    ...(!identityValid ? ["missingTimeline" as const] : []),
    ...(!canRender ? ["readOnly" as const] : []),
    ...(renderState === "active" ? ["renderActive" as const] : []),
    ...(conflictedHash && conflictedHash === timeline?.stateSha256 ? ["conflict" as const] : []),
  ];
  const reasons = [...new Set(admission)];

  async function start() {
    if (!timeline || reasons.length || request.current) return;
    if (!exports.availability.startRender.available) {
      setIssue("unavailable");
      return;
    }
    const key = `${projectId}:${timeline.timeline.id}:${timeline.stateSha256}`;
    // Preserve the key if the outcome is uncertain. An accepted retry receives a fresh key.
    if (idempotency.current?.key !== key) {
      idempotency.current = {
        key,
        id: `${mode.kind === "demo" ? "demo_req_" : "req_"}${crypto.randomUUID().replace(/-/g, "")}`,
      };
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    changeRenderState("admitting");
    let settledState: RenderState = "idle";
    setIssue(null);
    try {
      const result = await exports.startRender(
        projectId,
        {
          timelineId: timeline.timeline.id,
          stateSha256: timeline.stateSha256,
          requestId: idempotency.current.id,
        },
        { signal },
      );
      if (signal.aborted) return;
      if (result.kind === "success" && isExportId(mode.kind, result.data.jobId)) {
        idempotency.current = null;
        settledState = isTerminalRender(result.data) ? "idle" : "active";
        if (mode.kind === "demo")
          rememberSampleCaptions(exports, result.data.jobId, settings.captions);
        setSubmission({ job: result.data, timeline });
        setOpen(false);
        onRenderAccepted?.(result.data);
      } else if (result.kind === "conflict") {
        idempotency.current = null;
        setConflictedHash(timeline.stateSha256);
        setIssue("conflict");
        onConflict?.();
      } else if (
        result.kind === "unavailable" ||
        (result.kind === "error" &&
          result.message === "Rendering is not configured or a required service is unavailable.")
      ) {
        setIssue("unavailable");
      } else {
        if (result.kind === "error" && !result.retryable) idempotency.current = null;
        setIssue("error");
      }
    } catch {
      if (!signal.aborted) setIssue("error");
    } finally {
      if (!signal.aborted) {
        request.current = null;
        changeRenderState(settledState);
      }
    }
  }

  const show = () => {
    setIssue(null);
    setOpen(true);
  };
  const issueCopy =
    issue === "unavailable"
      ? { title: copy.unavailable, description: copy.renderService }
      : issue === "error"
        ? { title: copy.admissionFailed }
        : undefined;

  const activity = submission && (
    <RenderActivity
      {...{ projectId, projectName, locale, historyHref, onHistory }}
      jobId={submission.job.jobId}
      initialJob={submission.job}
      timeline={submission.timeline}
      earlierVersion={
        timeline != null &&
        (timeline.timeline.id !== submission.timeline.timeline.id ||
          timeline.stateSha256 !== submission.timeline.stateSha256)
      }
      canCancel={canRender}
      focusOnMount
      onActiveChange={trackActiveRender}
      headingLevel={headingLevel}
      {...(!reasons.length && !pending ? { retry: show } : {})}
    />
  );

  return (
    <>
      {trigger ? (
        trigger(show)
      ) : (
        <Button size="md" variant="primary" onClick={show}>
          {mode.kind === "demo"
            ? copy.exportVideo
            : locale === "ar"
              ? copy.exportVideo
              : "Render saved timeline"}
        </Button>
      )}
      <ExportDialog
        {...{ open, projectName, timeline, settings, locale, pending }}
        mode={mode.kind}
        onOpenChange={setOpen}
        blockers={reasons}
        onSettingsChange={setSettings}
        onSubmit={() => void start()}
        {...(issueCopy ? { issue: issueCopy } : {})}
      />
      {!open && issueCopy && (
        <Banner
          variant="warning"
          role="status"
          title={issueCopy.title}
          description={issueCopy.description}
        />
      )}
      {activity && (renderActivity ? renderActivity(activity) : activity)}
    </>
  );
}
