"use client";
import type { JobEventStream } from "../job-contract";
import { browserEditorApi, type EditorApi } from "./editor-api";
import { projectJobEvents } from "./job-event-stream";
import { Button } from "./ui/button";
import { CaptionControls } from "./caption-controls";

import { seconds } from "./editor/time";
import { useEditorController } from "./editor/use-editor-controller";
export { secondsToUs } from "./editor/time";

export function ManualEditor({
  projectId,
  mediaId,
  initialTimelineId,
  api = browserEditorApi,
  stream = projectJobEvents,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api?: EditorApi;
  stream?: JobEventStream;
}) {
  const {
    stored,
    clip,
    clips,
    setSelected,
    start,
    setStart,
    end,
    setEnd,
    split,
    setSplit,
    error,
    busy,
    setBusy,
    job,
    download,
    progress,
    running,
    load,
    mutate,
    onSaved,
    onUnavailable,
    onCaptionFailure,
  } = useEditorController({ projectId, mediaId, initialTimelineId, api, stream });
  return (
    <main className="min-w-0 px-4 py-6 md:px-8">
      <a href={`/projects/${encodeURIComponent(projectId)}`} className="text-sm text-muted">
        Back to media and analysis
      </a>
      <h1 className="mt-4 text-2xl font-semibold">Timeline editor</h1>
      {error ? (
        <p role="alert" className="mt-3 text-danger">
          {error}
        </p>
      ) : null}
      {!stored ? (
        <Button className="mt-4" disabled={busy || !mediaId} onClick={() => void mutate("create")}>
          Create timeline from video
        </Button>
      ) : (
        <>
          <section
            aria-label="Timeline"
            className="mt-6 rounded-lg border border-line p-4"
            data-timeline-id={stored.timeline.id}
            data-timeline-sha256={stored.stateSha256}
          >
            <div className="flex flex-wrap justify-between gap-3">
              <h2 className="font-semibold">Saved timeline</h2>
              <span>
                {seconds(stored.timeline.composition.durationUs)} seconds ·{" "}
                {stored.timeline.composition.width} × {stored.timeline.composition.height}
              </span>
            </div>
            <div className="mt-4 flex min-h-16 gap-1 overflow-x-auto">
              {clips.map((item, index) => (
                <button
                  key={item.id}
                  data-clip-id={item.id}
                  aria-pressed={clip?.id === item.id}
                  onClick={() => setSelected(item.id)}
                  className={`min-w-24 rounded border p-3 text-left text-sm ${clip?.id === item.id ? "border-paper bg-panel" : "border-line"}`}
                >
                  Clip {index + 1}
                  <br />
                  Source {seconds(item.inPoint)}–{seconds(item.outPoint)} s<br />
                  At {seconds(item.timelineStartUs)} s
                </button>
              ))}
            </div>
            <p className="mt-3 text-sm text-muted">
              Trim preserves clip placement and composition duration. Empty ranges render as black.
            </p>
            {clip ? (
              <div className="mt-4 flex flex-wrap items-end gap-3">
                <label className="text-sm">
                  Trim start (timeline seconds)
                  <input
                    className="mt-1 block rounded border border-line bg-ink p-2"
                    inputMode="decimal"
                    value={start}
                    disabled={busy || running}
                    onChange={(e) => setStart(e.target.value)}
                  />
                </label>
                <label className="text-sm">
                  Trim end (timeline seconds)
                  <input
                    className="mt-1 block rounded border border-line bg-ink p-2"
                    inputMode="decimal"
                    value={end}
                    disabled={busy || running}
                    onChange={(e) => setEnd(e.target.value)}
                  />
                </label>
                <Button disabled={busy || running} onClick={() => void mutate("trim")}>
                  Apply trim
                </Button>
                <label className="text-sm">
                  Split at (timeline seconds)
                  <input
                    className="mt-1 block rounded border border-line bg-ink p-2"
                    inputMode="decimal"
                    value={split}
                    disabled={busy || running}
                    onChange={(e) => setSplit(e.target.value)}
                  />
                </label>
                <Button disabled={busy || running} onClick={() => void mutate("split")}>
                  Split clip
                </Button>
              </div>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-3">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void load(stored.timeline.id)}
              >
                Reload saved timeline
              </Button>
              <Button disabled={busy || running} onClick={() => void mutate("render")}>
                Render saved timeline
              </Button>
            </div>
          </section>
          <CaptionControls
            projectId={projectId}
            stored={stored}
            assetId={clip?.sourceId ?? null}
            disabled={busy || running}
            onBusyChange={setBusy}
            onUnavailable={onUnavailable}
            onSaved={onSaved}
            onFailure={onCaptionFailure}
          />
          {job ? (
            <section
              aria-label="Export job"
              className="mt-6 rounded-lg border border-line p-4"
              data-export-job-id={job.jobId}
            >
              <h2 className="font-semibold">Export</h2>
              <p role="status">
                {job.status}
                {running && progress !== null ? ` · ${progress}%` : ""}
              </p>
              {running ? (
                <Button variant="secondary" disabled={busy} onClick={() => void mutate("cancel")}>
                  Cancel render
                </Button>
              ) : null}
              {job.status === "Failed" ? (
                <p>The render failed. Reload the timeline and start a new render.</p>
              ) : null}
              {job.status === "Completed" ? (
                <Button className="mt-3" disabled={busy} onClick={() => void mutate("download")}>
                  Open export
                </Button>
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
          ) : null}
        </>
      )}
    </main>
  );
}
