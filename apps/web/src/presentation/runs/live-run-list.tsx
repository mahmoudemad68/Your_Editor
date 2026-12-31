"use client";

import { Film, ListChecks, Play, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { RunHistoryEntry, RunHistoryPage } from "../../contracts/history-port";
import { useMessages } from "../i18n";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { EmptyState, ErrorState, Skeleton } from "../ui/surfaces";
import { useWorkspace } from "../workspace/workspace-provider";
import {
  isAccessDenied,
  runDate,
  runDuration,
  runReasonText,
  runRequestError,
} from "./live-run-copy";
import { RunBadge } from "./run-badge";
import { useRunRequest } from "./use-run-request";
import { openPath, useStartRun } from "./use-start-run";

/** Pages loaded after `first`. A refresh starts again from a new `first`, without them. */
interface OlderRuns extends RunHistoryPage {
  readonly first: RunHistoryPage;
}

/** Real agent runs of a live project, newest first, with their renders and audit trails. */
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
  const [refreshing, setRefreshing] = useState(false);
  const section = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  const beforeRefresh = useCallback(() => {
    hadFocus.current = section.current?.contains(document.activeElement) ?? false;
    setRefreshing(false);
  }, []);
  const { outcome, reload } = useRunRequest<RunHistoryPage>(load, undefined, beforeRefresh);
  const { start, starting, error } = useStartRun(projectId, navigate);
  const first = outcome?.kind === "success" ? outcome.data : undefined;
  const [older, setOlder] = useState<OlderRuns>();
  const [olderWanted, setOlderWanted] = useState(false);
  const [olderFailure, setOlderFailure] = useState<CapabilityOutcome<RunHistoryPage>>();
  const refreshButton = useRef<HTMLButtonElement>(null);
  const olderButton = useRef<HTMLButtonElement>(null);
  const focusAtPress = useRef<Element | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const extra = older && older.first === first ? older : undefined;
  const runs = first && [...first.runs, ...(extra?.runs ?? [])];
  const hasMore = (extra ?? first)?.hasMore ?? false;
  const loadingOlder = olderWanted && hasMore;

  // A new first page can remove the focused run or button. Refresh is always there.
  useLayoutEffect(() => {
    if (hadFocus.current && document.activeElement === document.body)
      refreshButton.current?.focus();
    hadFocus.current = false;
  }, [outcome]);

  // The button can be gone after the last page, so focus goes to the first run that was added.
  const focusIndex = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (focusIndex.current === undefined) return;
    const items = list.current?.children;
    (items?.[focusIndex.current] ?? items?.[items.length - 1])?.querySelector("a")?.focus();
    focusIndex.current = undefined;
  }, [older]);

  // The error appears above the button and can push it, with its focus, out of view.
  useLayoutEffect(() => {
    const button = olderButton.current;
    if (olderFailure && button && button === document.activeElement)
      button.scrollIntoView?.({ block: "nearest" });
  }, [olderFailure, refreshing]);

  // Older runs continue the list on screen. A refresh replaces that list, so the request waits
  // for the refresh, or is dropped and sent again, and then continues the refreshed list.
  useEffect(() => {
    if (!olderWanted || refreshing || !first || !hasMore) return;
    const shown = [...first.runs, ...(extra?.runs ?? [])];
    const last = shown.at(-1);
    if (!last) return;
    const controller = new AbortController();
    const land = (result: CapabilityOutcome<RunHistoryPage>) => {
      if (controller.signal.aborted) return;
      setOlderWanted(false);
      if (result.kind === "success") {
        // The user may have moved on while this loaded. Their focus is then left alone.
        const active = document.activeElement;
        if (active === focusAtPress.current || active === document.body)
          focusIndex.current = shown.length;
        setOlder({
          first,
          runs: [...(extra?.runs ?? []), ...result.data.runs],
          hasMore: result.data.hasMore,
        });
        return;
      }
      setOlderFailure(result);
      // Access may be lost for the whole list. If it is not, the failure shows after the refresh.
      if (isAccessDenied(result)) {
        setRefreshing(true);
        reload();
      }
    };
    void history
      .listRuns(projectId, { beforeRunId: last.runId, signal: controller.signal })
      .then(land, () => land({ kind: "error", message: "", retryable: true }));
    return () => controller.abort();
    // `reload` is new on every render and only sets state.
  }, [extra, first, hasMore, history, olderWanted, projectId, refreshing]);

  function refresh() {
    // A request for older runs outlives a refresh, but not a list that has none to add.
    if (!hasMore) setOlderWanted(false);
    setOlderFailure(undefined);
    setRefreshing(true);
    reload();
  }

  function loadOlder() {
    focusAtPress.current = document.activeElement;
    setOlderFailure(undefined);
    setOlderWanted(true);
  }

  return (
    <section ref={section} aria-labelledby="live-runs" className="grid gap-ui-16 pt-ui-8">
      <header className="flex flex-wrap items-start justify-between gap-ui-12">
        <div className="min-w-0">
          <h2 id="live-runs" className="text-latin-heading-2 font-semibold tracking-tight">
            {copy.title}
          </h2>
          <p className="ui-body mt-ui-8 text-text-secondary">{copy.intro}</p>
          {agent.availability.startRun?.available && (
            <p className="ui-body mt-ui-4 text-text-secondary">{copy.startInEditor}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-ui-8">
          <Button ref={refreshButton} size="md" icon={<RefreshCw size={16} />} onClick={refresh}>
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
              <Button size="md" onClick={refresh}>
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
        <ul ref={list} className="grid gap-ui-8">
          {runs.map((run) => (
            <RunItem key={run.runId} projectId={projectId} run={run} />
          ))}
        </ul>
      )}
      {olderFailure && runs && !refreshing && (
        <Banner
          role="alert"
          variant="error"
          title={copy.olderFailed}
          description={runRequestError(olderFailure, t.language)}
        />
      )}
      {(hasMore || extra) && runs && (
        <div className="flex flex-wrap items-center gap-ui-12">
          {hasMore && (
            <Button
              size="md"
              ref={olderButton}
              className="scroll-my-ui-16"
              loading={loadingOlder}
              focusableWhenLoading
              onClick={loadOlder}
            >
              {loadingOlder ? copy.olderLoading : copy.older}
            </Button>
          )}
          <span role="status" className="sr-only">
            {loadingOlder && copy.olderLoading}
          </span>
          <p role="status" className="ui-caption text-text-secondary">
            {copy.shown(new Intl.NumberFormat(t.locale).format(runs.length))}
          </p>
        </div>
      )}
    </section>
  );
}

function RunItem({ projectId, run }: { projectId: string; run: RunHistoryEntry }) {
  const t = useMessages();
  const copy = t.liveRuns;
  const root = `/projects/${encodeURIComponent(projectId)}`;
  const started = copy.startedAt(runDate(run.createdAt, t.locale));
  const reason = runReasonText(run, t.language);
  return (
    <li className="grid min-w-0 gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-12">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-ui-8">
        <h3 className="min-w-0 font-semibold">
          <time dateTime={new Date(Number(run.createdAt)).toISOString()}>{started}</time>
        </h3>
        <RunBadge status={run.status} label={copy.status[run.status]} />
      </div>
      {reason && <p className="ui-body text-text-secondary">{reason}</p>}
      <dl className="flex flex-wrap gap-x-ui-24 gap-y-ui-8">
        <Fact label={copy.prompt}>{copy.promptHidden}</Fact>
        <Fact label={copy.duration}>
          {typeof run.durationMs === "number"
            ? runDuration(run.durationMs, t.locale)
            : copy.stepStatus.running}
        </Fact>
        <Fact label={copy.cost}>{copy.costUnavailable}</Fact>
      </dl>
      <div className="flex flex-wrap items-center gap-ui-8">
        <RunLink
          href={`${root}/runs/${encodeURIComponent(run.runId)}`}
          icon={<ListChecks aria-hidden="true" size={16} strokeWidth={1.5} />}
          label={copy.audit}
          context={started}
        />
        {run.renderJobId ? (
          <RunLink
            href={`${root}/renders?job=${encodeURIComponent(run.renderJobId)}${run.timelineId ? `&timeline=${encodeURIComponent(run.timelineId)}` : ""}`}
            icon={<Film aria-hidden="true" size={16} strokeWidth={1.5} />}
            label={copy.openRender}
            context={started}
          />
        ) : (
          run.status === "completed" && (
            <p className="ui-caption text-text-secondary">{copy.noResult}</p>
          )
        )}
      </div>
    </li>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="ui-caption text-text-secondary">{label}</dt>
      <dd className="ui-label font-normal">{children}</dd>
    </div>
  );
}

/** Every run has the same links, so the start time tells them apart for screen readers. */
function RunLink({
  href,
  icon,
  label,
  context,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  context: string;
}) {
  return (
    <Button size="sm" asChild>
      <a href={href}>
        {icon}
        {label}
        <span className="sr-only">{` (${context})`}</span>
      </a>
    </Button>
  );
}
