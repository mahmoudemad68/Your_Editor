"use client";

import { Play, RefreshCw } from "lucide-react";
import { useCallback } from "react";
import type { RunHistoryEntry } from "../../contracts/history-port";
import { useMessages } from "../i18n";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { EmptyState, ErrorState, Skeleton } from "../ui/surfaces";
import { useWorkspace } from "../workspace/workspace-provider";
import { runDate, runRequestError, stopReasonText } from "./live-run-copy";
import { RunBadge } from "./run-badge";
import { useRunRequest } from "./use-run-request";
import { openPath, useStartRun } from "./use-start-run";

/** The API returns at most this many runs, so a full page may hide older ones. */
const RUN_PAGE_SIZE = 50;

/** Real agent runs of a live project, newest first. */
export function LiveRunList({
  projectId,
  navigate = openPath,
}: {
  projectId: string;
  navigate?: (path: string) => void;
}) {
  const { agent, history } = useWorkspace();
  const t = useMessages();
  const copy = t.liveRuns;
  const load = useCallback(
    (signal: AbortSignal) => history.listRuns(projectId, { signal }),
    [history, projectId],
  );
  const { outcome, reload } = useRunRequest<readonly RunHistoryEntry[]>(load);
  const { start, starting, error } = useStartRun(projectId, navigate);
  const runs = outcome?.kind === "success" ? outcome.data : undefined;

  return (
    <section aria-labelledby="live-runs" className="grid gap-ui-16 pt-ui-8">
      <header className="flex flex-wrap items-start justify-between gap-ui-12">
        <div className="min-w-0">
          <h2 id="live-runs" className="text-latin-heading-2 font-semibold tracking-tight">
            {copy.title}
          </h2>
          <p className="ui-body mt-ui-8 text-text-secondary">{copy.intro}</p>
        </div>
        <div className="flex flex-wrap gap-ui-8">
          <Button size="md" icon={<RefreshCw size={16} />} onClick={reload}>
            {copy.refresh}
          </Button>
          {agent.availability.startRun?.available && (
            <Button
              size="md"
              icon={<Play size={16} />}
              loading={starting}
              onClick={() => void start()}
            >
              {starting ? copy.starting : copy.start}
            </Button>
          )}
        </div>
      </header>
      {!agent.availability.startFromPrompt.available && (
        <Banner variant="warning" title={copy.plannerTitle} description={copy.plannerBody} />
      )}
      {error && (
        <Banner role="alert" variant="error" title={copy.startFailed} description={error} />
      )}
      {!outcome && (
        <div role="status">
          <span className="sr-only">{copy.loading}</span>
          <Skeleton kind="list-row" />
        </div>
      )}
      {outcome && outcome.kind !== "success" && (
        <div role="alert">
          <ErrorState
            context="projects"
            title={copy.loadFailed}
            description={runRequestError(outcome, t.language)}
            action={
              <Button size="md" onClick={reload}>
                {t.common.retry}
              </Button>
            }
          />
        </div>
      )}
      {runs?.length === 0 && (
        <EmptyState context="projects" title={copy.empty} description={copy.emptyBody} />
      )}
      {runs && runs.length > 0 && (
        <ul className="grid gap-ui-8">
          {runs.map((run) => (
            <li
              key={run.runId}
              className="flex min-w-0 flex-wrap items-start justify-between gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-12"
            >
              <div className="min-w-0">
                <a
                  href={`/projects/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(run.runId)}`}
                  className="inline-flex min-h-ui-28 items-center font-semibold underline-offset-4 hover:underline"
                >
                  <time dateTime={new Date(Number(run.createdAt)).toISOString()}>
                    {copy.startedAt(runDate(run.createdAt, t.locale))}
                  </time>
                </a>
                {run.stopReason && (
                  <p className="ui-caption text-text-secondary">
                    {stopReasonText(run.stopReason, copy)}
                  </p>
                )}
              </div>
              <RunBadge status={run.status} label={copy.status[run.status]} />
            </li>
          ))}
        </ul>
      )}
      {runs && runs.length >= RUN_PAGE_SIZE && (
        <p className="ui-caption text-text-secondary">{copy.older}</p>
      )}
    </section>
  );
}
