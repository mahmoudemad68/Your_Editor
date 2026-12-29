"use client";

import Link from "../locale-link";
import { useEffect, useRef, useState } from "react";
import type { EditorRender, EditorRenderFailure, EditorTimeline } from "../../editor-contract";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Progress } from "../ui/progress";
import { StatusBadge } from "../ui/badge";
import { useWorkspace } from "../workspace/workspace-provider";
import { ExportProjectName } from "./export-project-name";
import { exportCopy, type ExportLocale } from "./export-copy";
import { ExportReceipt } from "./export-receipt";
import { isTerminalRender, sampleCaptionsFor } from "./export-model";
import { useRenderTracking } from "./use-render-tracking";

interface RenderActivityProps {
  projectId: string;
  jobId: string;
  projectName: string;
  locale?: ExportLocale;
  initialJob?: EditorRender;
  timeline?: EditorTimeline;
  earlierVersion?: boolean;
  canCancel?: boolean;
  retry?: () => void;
  historyHref?: string;
  editorHref?: string;
  onHistory?: () => void;
  focusOnMount?: boolean;
  headingLevel?: 1 | 2;
  onActiveChange?: (active: boolean) => void;
}

export function renderStatus(status: EditorRender["status"], locale: ExportLocale) {
  const copy = exportCopy(locale);
  return {
    Queued: { status: "queued", label: copy.statusQueued, title: copy.queued },
    Running: { status: "processing", label: copy.statusProcessing, title: copy.running },
    Retrying: { status: "processing", label: copy.statusRetrying, title: copy.retrying },
    Completed: { status: "ready", label: copy.statusReady, title: copy.ready },
    Failed: { status: "failed", label: copy.statusFailed, title: copy.failed },
    Cancelled: { status: "cancelled", label: copy.statusCancelled, title: copy.cancelled },
  }[status] as {
    status: "queued" | "processing" | "ready" | "failed" | "cancelled";
    label: string;
    title: string;
  };
}

/** Mostly files that the renderer finished and the output check refused. */
const failureCopy = {
  render_output_size_invalid: "failedSize",
  render_output_container_invalid: "failedContainer",
  render_output_resolution_invalid: "failedResolution",
  render_output_frame_rate_invalid: "failedFrameRate",
  render_output_duration_invalid: "failedDuration",
  render_output_streams_invalid: "failedStreams",
  render_output_loudness_invalid: "failedLoudness",
  render_output_music_level_invalid: "failedMusicLevel",
  render_text_glyphs_missing: "failedGlyphs",
  render_failed: "failedReason",
} as const satisfies Record<EditorRenderFailure, keyof ReturnType<typeof exportCopy>>;

export function RenderActivity(props: RenderActivityProps) {
  // A successor has a fresh subscription, request lifetime, and receipt.
  return <TrackedRenderActivity key={`${props.projectId}:${props.jobId}`} {...props} />;
}

function TrackedRenderActivity({
  projectId,
  jobId,
  projectName,
  locale = "en",
  initialJob,
  timeline,
  earlierVersion = false,
  canCancel = false,
  retry,
  historyHref,
  editorHref,
  onHistory,
  focusOnMount = false,
  headingLevel = 2,
  onActiveChange,
}: RenderActivityProps) {
  const { exports, jobEvents, mode } = useWorkspace();
  const demo = mode.kind === "demo";
  const copy = exportCopy(locale);
  const Heading = headingLevel === 1 ? "h1" : "h2";
  const liveAmount = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const heading = useRef<HTMLHeadingElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const cancellation = useRef<AbortController | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [requested, setRequested] = useState(false);
  const [cancelError, setCancelError] = useState(false);
  const tracking = useRenderTracking({
    exports,
    stream: jobEvents,
    mode: mode.kind,
    projectId,
    jobId,
    ...(initialJob ? { initialJob } : {}),
  });
  const { job, issue, progress } = tracking;
  const active = Boolean(job && !isTerminalRender(job));
  const cancelling = active && requested;
  const status = job && renderStatus(job.status, locale);
  const title = cancelling
    ? demo
      ? copy.sampleRequested
      : copy.requested
    : job?.status === "Cancelled" && demo
      ? copy.sampleCancelled
      : (status?.title ?? (issue ? copy.statusUnavailable : copy.checking));

  useEffect(() => {
    if (focusOnMount) heading.current?.focus();
  }, [focusOnMount]);
  useEffect(() => () => cancellation.current?.abort(), []);
  useEffect(() => onActiveChange?.(active), [active, onActiveChange]);

  async function cancel() {
    if (!canCancel || !active || requested || cancellation.current) return;
    const controller = new AbortController();
    cancellation.current = controller;
    const { signal } = controller;
    setRequested(true);
    setCancelError(false);
    try {
      const result = await exports.cancelRender(projectId, jobId, { signal });
      if (signal.aborted) return;
      if (result.kind === "success") {
        tracking.accept(result.data);
        tracking.refresh();
        return;
      }
      setCancelError(true);
      setRequested(false);
      tracking.refresh();
    } catch {
      if (!signal.aborted) {
        setCancelError(true);
        setRequested(false);
      }
    } finally {
      if (!signal.aborted) cancellation.current = null;
    }
  }

  const finished = job?.status === "Completed";
  const announcedProgress =
    progress === undefined || cancelling ? null : liveAmount.format(Math.floor(progress / 10) / 10);
  const recoverable = job?.status === "Failed" || job?.status === "Cancelled";
  const running = job?.status === "Running";
  const encoding = running && (demo || (progress ?? 0) > 0);
  const format = demo ? copy.sampleMp4 : copy.codec;
  const reason = job?.failureReason;
  const failure = demo
    ? copy.demoFailure
    : reason && Object.hasOwn(failureCopy, reason)
      ? copy[failureCopy[reason]]
      : tracking.processingFailed
        ? copy.failedReason
        : copy.failureUnknown;

  return (
    <section aria-label={copy.jobLabel} data-export-job-id={job?.jobId} className="min-w-0">
      <p role="status" aria-atomic="true" className="sr-only">
        {finished && locale === "en" ? copy.completed : title}
        {announcedProgress && ` · ${announcedProgress}`}
        {finished && earlierVersion && ` · ${copy.earlierVersion}`}
      </p>
      <p className="ui-caption font-semibold tracking-wide text-text-secondary uppercase">
        {copy.activity}
      </p>
      <Heading
        ref={heading}
        tabIndex={-1}
        className="mt-ui-4 text-2xl font-semibold tracking-tight sm:text-[2rem]"
      >
        {title}
      </Heading>
      <p className="ui-body mt-ui-4 text-text-secondary">
        <ExportProjectName name={projectName} locale={locale} demo={demo} />
        {job &&
          ` · ${finished && earlierVersion ? copy.earlierSaved : demo ? copy.sample : copy.saved}`}
      </p>
      {finished && earlierVersion && (
        <p className="ui-body mt-ui-4 text-text-secondary">{copy.earlierVersion}</p>
      )}
      <div className="mt-ui-24 grid min-w-0 gap-ui-16 rounded-12 border border-line bg-surface p-ui-16 sm:p-ui-24">
        {status && (
          <div className="flex flex-wrap items-center justify-between gap-ui-8">
            <p className="font-semibold">
              <bdi>{format}</bdi>
            </p>
            <StatusBadge
              status={cancelling ? "processing" : status.status}
              label={cancelling ? copy.statusRequested : status.label}
            />
          </div>
        )}
        {demo && <p className="ui-caption text-status-warning-text">{copy.simulated}</p>}
        {!job && !issue && (
          <Progress state="indeterminate" label={copy.checking} workingLabel={copy.calculating} />
        )}
        {issue && (
          <Banner variant="warning" title={job ? copy.statusUnavailable : undefined}>
            <Button size="sm" className={job ? "mt-ui-8" : undefined} onClick={tracking.refresh}>
              {copy.tryAgain}
            </Button>
          </Banner>
        )}
        {job && active && !cancelling && (
          <Progress
            label={
              running
                ? encoding
                  ? copy.encoding
                  : copy.prepare
                : job.status === "Retrying"
                  ? copy.retrying
                  : copy.waiting
            }
            {...(progress === undefined ? { state: "indeterminate" } : { value: progress })}
            workingLabel={copy.calculating}
            formatValue={(value) => liveAmount.format(value / 100)}
          />
        )}
        {(running || finished) && !cancelling && (
          <ol aria-label={copy.activity} className="grid gap-ui-12">
            {[
              [copy.prepare, copy.prepareText, finished || encoding ? "ready" : "processing"],
              [
                copy.encode,
                copy.encodeText,
                finished ? "ready" : encoding ? "processing" : "queued",
              ],
              [copy.verify, copy.verifyText, finished ? "ready" : "queued"],
            ].map(([stage, description, state]) => (
              <li
                key={stage}
                className="flex min-w-0 flex-wrap items-center justify-between gap-ui-8"
              >
                <div>
                  <p className="ui-label">{stage}</p>
                  <p className="ui-caption text-text-secondary">{description}</p>
                </div>
                <StatusBadge
                  status={state as "ready" | "processing" | "queued"}
                  label={
                    state === "ready"
                      ? copy.statusReady
                      : state === "processing"
                        ? copy.statusProcessing
                        : copy.statusQueued
                  }
                />
              </li>
            ))}
          </ol>
        )}
        {active && !cancelling && (
          <dl className="ui-body flex flex-wrap justify-between gap-ui-8 text-text-secondary">
            <dt>{copy.eta}</dt>
            <dd>{demo && running ? copy.demoEta : copy.calculating}</dd>
          </dl>
        )}
        {cancelling && (
          <Banner
            variant="warning"
            description={demo ? copy.demoCancelPending : copy.cancelDescription}
          />
        )}
        {job?.status === "Cancelled" && (
          <p className="ui-body text-text-secondary">
            {demo ? copy.demoCancelConfirmed : copy.cancelConfirmed}
          </p>
        )}
        {job?.status === "Failed" && <Banner variant="error" description={failure} />}
        {cancelError && active && (
          <Banner variant="error" role="alert" description={copy.requestFailed} />
        )}
        {finished && (
          <ExportReceipt
            {...{ projectId, jobId, exports, locale, timeline }}
            demoCaptions={demo ? sampleCaptionsFor(exports, jobId) : undefined}
            mode={mode.kind}
          />
        )}
        <div className="flex flex-wrap gap-ui-8 empty:hidden">
          {active && canCancel && !cancelling && (
            <Button ref={cancelButton} size="md" onClick={() => setConfirm(true)}>
              {copy.cancelRender}
            </Button>
          )}
          {canCancel && (
            <Dialog
              title={copy.cancelTitle}
              description={copy.cancelDescription}
              open={confirm && Boolean(active)}
              onOpenChange={setConfirm}
              variant="destructive"
              closeLabel={copy.close}
              cancelLabel={copy.keepRender}
              confirm={{ label: copy.cancelRender, onConfirm: () => void cancel() }}
              restoreFocus={() => (cancelButton.current ?? heading.current)?.focus()}
            />
          )}
          {recoverable && retry && (
            <Button size="md" variant="primary" onClick={retry}>
              {copy.retry}
            </Button>
          )}
          {recoverable && !retry && editorHref && (
            <Button asChild size="md" variant="primary">
              <Link href={editorHref}>{copy.backEditor}</Link>
            </Button>
          )}
          {historyHref && !onHistory && (
            <Button asChild size="md" variant="ghost">
              <Link href={historyHref}>{copy.viewHistory}</Link>
            </Button>
          )}
          {onHistory && (
            <Button size="md" variant="ghost" onClick={onHistory}>
              {copy.viewHistory}
            </Button>
          )}
        </div>
        {job?.status === "Failed" && retry && (
          <p className="ui-caption text-text-secondary">{copy.newRequest}</p>
        )}
      </div>
    </section>
  );
}
