"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { ExportsPort } from "../../contracts/exports-port";
import type {
  HistoryPort,
  RenderHistoryEntry,
  RunHistoryEntry,
} from "../../contracts/history-port";
import { Button } from "../ui/button";
import type { EditIntent } from "./edit-guard";
import type { EditorController } from "./use-editor-controller";

function ActivityList({
  mode,
  history,
  projectId,
  refreshKey,
}: {
  mode: "live" | "demo";
  history: HistoryPort | null;
  projectId: string;
  /** Changes when a job or the saved state changes, so the list reads the history again. */
  refreshKey: string;
}) {
  const [renders, setRenders] = useState<readonly RenderHistoryEntry[] | null>(null);
  const [runs, setRuns] = useState<readonly RunHistoryEntry[] | null>(null);
  const available = Boolean(
    history?.availability.listRenders.available && history.availability.listRuns.available,
  );
  useEffect(() => {
    if (!history || !available) return;
    const controller = new AbortController();
    void Promise.all([
      history.listRenders(projectId, { signal: controller.signal }),
      history.listRuns(projectId, { signal: controller.signal }),
    ]).then(([renderOutcome, runOutcome]) => {
      if (controller.signal.aborted) return;
      if (renderOutcome.kind === "success") setRenders(renderOutcome.data);
      if (runOutcome.kind === "success") setRuns(runOutcome.data);
    });
    return () => controller.abort();
  }, [history, available, projectId, refreshKey]);
  if (!available)
    return (
      <p className="ui-caption text-text-secondary">
        Project activity history is not available yet. The current export stays listed here.
      </p>
    );
  // Demo history only ever holds simulated work; say so on every entry.
  const kind = (label: string) => (mode === "demo" ? `${label} (simulated)` : label);
  const entries = [
    ...(runs ?? [])
      .filter((run) => !run.archived)
      .map((run) => `${kind("Plan")} · ${run.summary} · ${run.status}`),
    ...(renders ?? []).map((render) => `${kind("Render")} · ${render.status}`),
  ];
  return entries.length === 0 ? (
    <p className="ui-caption text-text-secondary">No activity in this sample workspace yet.</p>
  ) : (
    <ul aria-label="Recent activity" className="grid gap-ui-4 text-sm">
      {entries.map((entry, index) => (
        <li key={index} className="rounded-6 bg-surface-raised px-ui-8 py-ui-4">
          {entry}
        </li>
      ))}
    </ul>
  );
}

export function ActivityDrawer({
  mode,
  controller,
  projectId,
  history,
  exports,
  open,
  onOpenChange,
  guard,
  renderButtonRef,
}: {
  mode: "live" | "demo";
  controller: EditorController;
  projectId: string;
  history: HistoryPort | null;
  exports: ExportsPort | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The editor's single editing guard: why an intent cannot run, or null. */
  guard: (intent: EditIntent) => string | null;
  renderButtonRef?: React.Ref<HTMLButtonElement>;
}) {
  const { stored, job, running, progress, download, mutate } = controller;
  const renderReasonId = useId();
  const renderReason = stored ? guard("render") : null;
  // An export that is rendering is not a reason to hide: the job section below shows it.
  const visibleRenderReason = running ? null : renderReason;
  const [sample, setSample] = useState<string | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);

  useEffect(() => {
    setSample(null);
    setSampleError(null);
  }, [job?.jobId]);

  async function openSample() {
    if (!exports || !job) return;
    const outcome = await exports.readResult(projectId, job.jobId);
    if (outcome.kind === "success" && outcome.data.kind === "demo-sample")
      setSample(outcome.data.label);
    else if (outcome.kind !== "success" && outcome.kind !== "cancelled")
      setSampleError(outcome.message);
  }

  return (
    <section
      aria-label="Activity and exports"
      className="border-t border-border-default bg-surface"
    >
      <div className="flex flex-wrap items-center gap-ui-8 px-ui-12 py-ui-4">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls="editor-activity-body"
          icon={open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          onClick={() => onOpenChange(!open)}
        >
          Activity &amp; exports
        </Button>
        <span className="ui-caption text-text-secondary">
          {job
            ? `${mode === "demo" ? "Simulated export" : "Export"} ${job.status.toLocaleLowerCase()}`
            : "No active jobs"}
        </span>
        {stored ? (
          <Button
            ref={renderButtonRef}
            className="ms-auto"
            disabled={Boolean(renderReason)}
            aria-describedby={renderReason ? renderReasonId : undefined}
            onClick={() => {
              onOpenChange(true);
              void mutate("render");
            }}
          >
            Render saved timeline
          </Button>
        ) : null}
        {renderReason ? (
          <p
            id={renderReasonId}
            className={
              visibleRenderReason ? "ui-caption basis-full text-end text-text-secondary" : "sr-only"
            }
          >
            {renderReason}
          </p>
        ) : null}
      </div>
      <div id="editor-activity-body" hidden={!open} className="grid gap-ui-12 px-ui-12 pb-ui-12">
        {job ? (
          <section
            aria-label="Export job"
            className="rounded-8 border border-border-default p-ui-12"
            data-export-job-id={job.jobId}
          >
            <h2 className="font-semibold">Export</h2>
            <p role="status">
              {job.status}
              {running && progress !== null ? ` · ${progress}%` : ""}
            </p>
            {running ? (
              <Button
                variant="secondary"
                disabled={Boolean(guard("cancel"))}
                onClick={() => void mutate("cancel")}
              >
                Cancel render
              </Button>
            ) : null}
            {job.status === "Failed" ? (
              <p>The render failed. Reload the timeline and start a new render.</p>
            ) : null}
            {job.status === "Completed" && mode === "live" ? (
              <Button
                className="mt-3"
                disabled={Boolean(guard("download"))}
                onClick={() => void mutate("download")}
              >
                Open export
              </Button>
            ) : null}
            {job.status === "Completed" && mode === "demo" ? (
              <Button
                className="mt-3"
                disabled={Boolean(guard("download"))}
                onClick={() => void openSample()}
              >
                View sample result
              </Button>
            ) : null}
            {sample ? <p className="mt-2 text-sm">{sample}</p> : null}
            {sampleError ? (
              <p className="mt-2 text-sm text-status-danger-text">{sampleError}</p>
            ) : null}
            {download ? (
              <div className="mt-4">
                <video
                  aria-label="Rendered export"
                  className="w-full max-w-3xl"
                  controls
                  preload="metadata"
                  src={download.previewUrl}
                />
                <a
                  className="mt-3 inline-block underline"
                  href={download.downloadUrl}
                  download="export.mp4"
                >
                  Download MP4
                </a>
                <p className="mt-2 text-sm text-muted">
                  Links expire after one minute. Use Open export to refresh them.
                </p>
              </div>
            ) : null}
          </section>
        ) : (
          <p className="ui-caption text-text-secondary">
            {stored
              ? "Render the saved timeline to create an export. Rendering uses the saved state only."
              : "Create a timeline to render an export."}
          </p>
        )}
        <ActivityList
          mode={mode}
          history={history}
          projectId={projectId}
          refreshKey={`${job?.jobId ?? ""}:${job?.status ?? ""}:${stored?.stateSha256 ?? ""}`}
        />
      </div>
    </section>
  );
}
