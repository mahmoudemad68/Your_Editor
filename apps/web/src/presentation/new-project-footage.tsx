"use client";

import { CircleAlert, CircleCheck, Circle, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ProjectRecord } from "../project-contract";
import { useMessages } from "./i18n";
import { MediaWorkspace } from "./media-upload";
import type { NewProjectDraft } from "./new-project-draft";
import { runRequestError } from "./runs/live-run-copy";
import type { HashOptions } from "./sha256-file";
import { displayTextOr } from "./text/display-text";
import { Banner } from "./ui/banner";
import { Button } from "./ui/button";
import { Select } from "./ui/fields";
import { useFootageReadiness, type CheckStatus } from "./use-footage-readiness";
import { useWorkspace } from "./workspace/workspace-provider";

const checkIcons = {
  waiting: { Icon: Circle, tone: "text-text-secondary" },
  working: { Icon: LoaderCircle, tone: "text-status-info-text motion-safe:animate-spin" },
  done: { Icon: CircleCheck, tone: "text-status-success-text" },
  failed: { Icon: CircleAlert, tone: "text-status-danger-text" },
  unavailable: { Icon: TriangleAlert, tone: "text-status-warning-text" },
} satisfies Record<CheckStatus, { Icon: typeof Circle; tone: string }>;

/**
 * Last wizard step: upload footage, wait for its analysis, then start the agent run. The run is
 * never requested before the speech and silence analysis has ended, and never when no planner is
 * configured.
 */
export function NewProjectFootage({
  project,
  draft,
  hashFile,
  onStarted,
}: {
  project: ProjectRecord;
  draft: Pick<NewProjectDraft, "prompt" | "brief">;
  hashFile?: (file: Blob, options?: HashOptions) => Promise<string>;
  onStarted: (runId: string) => void;
}) {
  const { projects, jobs, jobEvents, editor, agent } = useWorkspace();
  const t = useMessages();
  const copy = t.newProject;
  const [mediaId, setMediaId] = useState<string | null>(null);
  const { readiness, refresh, retryPreparation } = useFootageReadiness(project.id, mediaId);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState<string | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const request = useRef<AbortController | null>(null);
  // Kept across attempts so that trying again does not create another timeline.
  const timeline = useRef<{ mediaId: string; id: string; stateSha256: string } | null>(null);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
    },
    [],
  );

  const { videos, selected, stale } = readiness;
  const failed = readiness.prepare === "failed" || readiness.analysis === "failed";
  // Silence that cannot be measured only costs the cleanup, so it must not hold the creator back.
  const unmeasured = readiness.silence === "unavailable";
  const ready = readiness.analysis === "done" && (readiness.silence === "done" || unmeasured);
  const planner = agent.availability.startFromPrompt.available && !refused;
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const { unprepared } = readiness;
  const canRetry = project.role !== "viewer";

  async function prepareAgain(id: string) {
    // The button goes away once the retry is queued.
    statusRef.current?.focus();
    setRetrying(true);
    setRetryFailed(null);
    const queued = await retryPreparation(id);
    setRetrying(false);
    if (!queued) setRetryFailed(id);
  }

  async function start() {
    if (request.current || !selected || !ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setStarting(true);
    setStartError(null);
    const fail = (outcome: Parameters<typeof runRequestError>[0]) => {
      if (!signal.aborted) setStartError(runRequestError(outcome, t.language));
    };
    try {
      if (timeline.current?.mediaId !== selected.id) {
        const created = await editor.create(project.id, selected.id, signal);
        if (signal.aborted) return;
        if (!created.ok) return fail({ kind: "error", message: created.message, retryable: true });
        timeline.current = {
          mediaId: selected.id,
          id: created.data.timeline.id,
          stateSha256: created.data.stateSha256,
        };
      }
      const outcome = await agent.startFromPrompt(
        project.id,
        {
          prompt: draft.prompt.trim(),
          brief: draft.brief,
          timelineId: timeline.current.id,
          stateSha256: timeline.current.stateSha256,
        },
        { signal },
      );
      if (signal.aborted) return;
      if (outcome.kind === "success") onStarted(outcome.data.runId);
      else if (outcome.kind === "unavailable") setRefused(true);
      else fail(outcome);
    } catch {
      fail({ kind: "error", message: "", retryable: true });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setStarting(false);
      }
    }
  }

  const waiting = failed
    ? unprepared
      ? canRetry
        ? copy.preparationFailed
        : copy.preparationFailedViewer
      : copy.mediaFailed
    : ready
      ? unmeasured
        ? copy.readyWithoutSilence
        : copy.ready
      : readiness.prepare === "done"
        ? copy.waitingAnalysis
        : selected
          ? copy.waitingPrepare
          : copy.waitingUpload;

  return (
    <div className="grid min-w-0 gap-ui-16">
      <MediaWorkspace
        project={project}
        api={projects}
        jobApi={jobs}
        jobStream={jobEvents}
        onUploaded={refresh}
        {...(hashFile ? { hashFile } : {})}
      />
      <section
        aria-labelledby="wizard-readiness"
        className="grid gap-ui-12 border-bs border-line pt-ui-16"
      >
        <h3 id="wizard-readiness" className="font-semibold">
          {copy.readiness}
        </h3>
        {videos.length > 1 && selected && (
          <Select
            label={copy.sourceLabel}
            value={selected.id}
            disabled={starting}
            onChange={(event) => setMediaId(event.target.value)}
          >
            {videos.map((video) => (
              <option key={video.id} value={video.id}>
                {displayTextOr(video.displayFilename ?? "", copy.sourceLabel)}
              </option>
            ))}
          </Select>
        )}
        <ul className="grid gap-ui-8">
          {(Object.keys(copy.checks) as (keyof typeof copy.checks)[]).map((check) => {
            const status = readiness[check];
            const { Icon, tone } = checkIcons[status];
            return (
              <li key={check} className="flex flex-wrap items-center gap-ui-8">
                <Icon
                  aria-hidden="true"
                  size={20}
                  strokeWidth={1.5}
                  className={`shrink-0 ${tone}`}
                />
                <span className="ui-label">{copy.checks[check]}</span>
                <span className="ui-caption text-text-secondary">{copy.checkStatus[status]}</span>
              </li>
            );
          })}
        </ul>
        <p
          ref={statusRef}
          tabIndex={-1}
          role="status"
          className="ui-body text-text-secondary outline-none"
        >
          {waiting}
        </p>
        {stale && <p className="ui-caption text-text-secondary">{copy.readinessFailed}</p>}
        {unprepared && selected && retryFailed === selected.id && (
          <Banner role="alert" variant="error" title={copy.retryPreparationFailed} />
        )}
        {failed && selected && (
          <div className="flex flex-wrap gap-ui-8">
            {unprepared && canRetry && (
              <Button size="md" loading={retrying} onClick={() => void prepareAgain(selected.id)}>
                {copy.retryPreparation}
              </Button>
            )}
            <Button asChild size="md" className="w-fit">
              <a href={`${base}/media/${encodeURIComponent(selected.id)}`}>{copy.openMedia}</a>
            </Button>
          </div>
        )}
      </section>
      {!planner && (
        <Banner
          role="status"
          variant="warning"
          title={copy.plannerTitle}
          description={copy.plannerBody}
        />
      )}
      {startError && (
        <Banner role="alert" variant="error" title={copy.startFailed} description={startError} />
      )}
      <div className="flex flex-wrap justify-end gap-ui-8">
        <Button asChild size="md" variant={planner ? "ghost" : "secondary"}>
          <a href={base}>{copy.openProject}</a>
        </Button>
        {planner ? (
          <Button
            size="md"
            variant="primary"
            loading={starting}
            aria-disabled={!ready || undefined}
            onClick={() => void start()}
          >
            {starting ? copy.starting : copy.startRun}
          </Button>
        ) : (
          <Button asChild size="md" variant="primary">
            <a
              href={`${base}/editor${selected ? `?media=${encodeURIComponent(selected.id)}` : ""}`}
            >
              {copy.openEditor}
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}
