"use client";
import { contentLanguage } from "../text/content-language";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRunStatus, AgentRunView } from "../../contracts/agent-port";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { RunHistoryEntry, SamplePromptSummary } from "../../contracts/history-port";
import { useMessages } from "../i18n";
import { displayText, displayTextOr, isolateText } from "../text/display-text";
import { Badge, StatusBadge } from "../ui/badge";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { SearchField, Select } from "../ui/fields";
import { useFocusRecovery } from "../ui/use-focus-recovery";
import { EmptyState, ErrorState, Skeleton } from "../ui/surfaces";
import { useWorkspace } from "../workspace/workspace-provider";

export function RunPanel({
  projectId,
  runId,
  prompts = false,
}: {
  projectId: string;
  runId?: string | undefined;
  prompts?: boolean | undefined;
}) {
  const { agent, mode } = useWorkspace();
  const t = useMessages();
  if (mode.kind === "live") {
    const availability = agent.availability.startFromPrompt;
    return (
      <section className="grid gap-ui-12 pt-ui-8">
        <h2 className="text-latin-heading-2 font-semibold tracking-tight">{t.project.runsTitle}</h2>
        <Banner
          title={t.project.runsBody}
          description={!availability.available && <code dir="ltr">{availability.reason}</code>}
        />
      </section>
    );
  }
  const base = `/demo/projects/${encodeURIComponent(projectId)}/runs`;
  return runId ? (
    <RunDetail projectId={projectId} runId={runId} base={base} />
  ) : prompts ? (
    <PromptHistory projectId={projectId} base={base} />
  ) : (
    <RunList projectId={projectId} base={base} />
  );
}

function useRunRequest<T>(
  load: (signal: AbortSignal) => Promise<CapabilityOutcome<T>>,
  subscribe?: (listener: () => void) => () => void,
  beforeRefresh?: () => void,
) {
  const [outcome, setOutcome] = useState<CapabilityOutcome<T>>();
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useEffect(() => {
    let request: AbortController | undefined;
    function refresh() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void load(controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          beforeRefresh?.();
          setOutcome(result);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          beforeRefresh?.();
          setOutcome({ kind: "error", message: "Could not load sample history.", retryable: true });
        });
    }
    refresh();
    const unsubscribe = subscribe?.(refresh);
    return () => {
      request?.abort();
      unsubscribe?.();
    };
  }, [beforeRefresh, load, revision, subscribe]);
  return { outcome, reload };
}

function RequestState({
  outcome,
  reload,
}: {
  outcome: CapabilityOutcome<unknown> | undefined;
  reload: () => void;
}) {
  const t = useMessages();
  if (!outcome)
    return (
      <div role="status">
        <span className="sr-only">{t.sampleRuns.loading}</span>
        <Skeleton kind="list-row" />
      </div>
    );
  if (outcome.kind === "success") return null;
  return (
    <div role="alert">
      <ErrorState
        context="projects"
        title={t.sampleRuns.unavailable}
        description={
          outcome.kind === "cancelled" ? t.sampleRuns.cancelled : t.sampleRuns.loadFailed
        }
        action={
          <Button size="md" onClick={reload}>
            {t.common.retry}
          </Button>
        }
      />
    </div>
  );
}

function RunBadge({ status }: { status: AgentRunStatus }) {
  const { sampleRuns } = useMessages();
  return (
    <StatusBadge
      status={
        status === "completed"
          ? "ready"
          : status === "cancelled"
            ? "cancelled"
            : status === "failed" || status === "queued"
              ? status
              : "processing"
      }
      label={sampleRuns.status[status]}
    />
  );
}

function RunList({ projectId, base }: { projectId: string; base: string }) {
  const { history } = useWorkspace();
  const { sampleRuns: copy } = useMessages();
  const load = useCallback(
    (signal: AbortSignal) => history.listRuns(projectId, { signal }),
    [history, projectId],
  );
  const { outcome, reload } = useRunRequest<readonly RunHistoryEntry[]>(
    load,
    history.subscribeRuns,
  );
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const entries =
    outcome?.kind === "success"
      ? outcome.data.filter(
          (run) =>
            (filter === "all" || filter === run.status) &&
            run.summary.toLowerCase().includes(search.trim().toLowerCase()),
        )
      : undefined;
  return (
    <div className="grid gap-ui-16">
      <header className="flex flex-wrap items-start justify-between gap-ui-12">
        <div>
          <h2 className="text-3xl font-semibold tracking-tight">{copy.title}</h2>
          <p className="ui-body mt-ui-8 text-text-secondary">{copy.listIntro}</p>
        </div>
        <Button asChild size="md">
          <a href={`${base}/prompts`}>{copy.prompts}</a>
        </Button>
      </header>
      <div className="flex flex-wrap items-end gap-ui-12">
        <div className="min-w-0 flex-1 basis-48">
          <SearchField
            label={copy.search}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Select
          label={copy.filter}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        >
          <option value="all">{copy.all}</option>
          {Object.entries(copy.status).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      <RequestState outcome={outcome} reload={reload} />
      {entries &&
        (entries.length ? (
          <ul className="grid gap-ui-8">
            {entries.map((run) => (
              <li
                key={run.runId}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-12"
              >
                <div className="min-w-0">
                  <h2 className="font-semibold">
                    <a
                      href={`${base}/${encodeURIComponent(run.runId)}`}
                      className="inline-flex min-h-ui-28 items-center underline-offset-4 hover:underline"
                    >
                      <bdi
                        dir="auto"
                        lang={contentLanguage(displayTextOr(run.summary, copy.untitled))}
                      >
                        {displayTextOr(run.summary, copy.untitled)}
                      </bdi>
                    </a>
                  </h2>
                  {(run.approval || run.appliedCount !== undefined) && (
                    <p className="overflow-anywhere ui-caption text-text-secondary">
                      {[
                        run.approval && copy.decisions[run.approval],
                        run.appliedCount !== undefined && copy.count(run.appliedCount),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                </div>
                <RunBadge status={run.status} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState context="search" title={copy.noMatches} description={copy.filterHint} />
        ))}
    </div>
  );
}

function PromptHistory({ projectId, base }: { projectId: string; base: string }) {
  const { history } = useWorkspace();
  const { sampleRuns: copy } = useMessages();
  const load = useCallback(
    (signal: AbortSignal) =>
      history.listPromptSummaries?.(projectId, { signal }) ??
      Promise.resolve({
        kind: "not-found" as const,
        message: "No sample prompt summaries are available.",
      }),
    [history, projectId],
  );
  const { outcome, reload } = useRunRequest<readonly SamplePromptSummary[]>(load);
  return (
    <div className="grid gap-ui-16">
      <Button asChild size="sm" className="w-fit" variant="ghost">
        <a href={base}>{copy.back}</a>
      </Button>
      <header>
        <h2 className="text-3xl font-semibold tracking-tight">{copy.prompts}</h2>
        <p className="ui-body mt-ui-8 text-text-secondary">{copy.promptsIntro}</p>
      </header>
      <RequestState outcome={outcome} reload={reload} />
      {outcome?.kind === "success" && (
        <ul className="grid gap-ui-12">
          {outcome.data.map((prompt) => (
            <li
              key={prompt.runId}
              className="rounded-8 border border-border-default bg-surface p-ui-16"
            >
              <h2 className="font-semibold">
                <a
                  className="inline-flex min-h-ui-28 items-center underline-offset-4 hover:underline"
                  href={`${base}/${encodeURIComponent(prompt.runId)}`}
                >
                  <bdi
                    dir="auto"
                    lang={contentLanguage(displayTextOr(prompt.title, copy.untitled))}
                  >
                    {displayTextOr(prompt.title, copy.untitled)}
                  </bdi>
                </a>
              </h2>
              <p className="ui-body text-text-secondary">
                <bdi dir="auto" lang={contentLanguage(prompt.intent)}>
                  {prompt.intent}
                </bdi>
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunDetail({ projectId, runId, base }: { projectId: string; runId: string; base: string }) {
  const { agent, history } = useWorkspace();
  const t = useMessages();
  const copy = t.sampleRuns;
  const changesHeading = useRef<HTMLHeadingElement>(null);
  const revertTrigger = useRef<HTMLButtonElement>(null);
  const rememberFocus = useFocusRecovery(changesHeading);
  const load = useCallback(
    (signal: AbortSignal) => agent.readRun(projectId, runId, { signal }),
    [agent, projectId, runId],
  );
  const { outcome, reload } = useRunRequest<AgentRunView>(
    load,
    history.subscribeRuns,
    rememberFocus,
  );
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [projectId, runId]);

  async function undo(changeId?: string) {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setBusy(changeId ?? "all");
    setNotice(undefined);
    try {
      const result = changeId
        ? await history.undoRunChange?.(projectId, runId, changeId, { signal: request.signal })
        : await history.revertRun?.(projectId, runId, { signal: request.signal });
      if (request.signal.aborted) return;
      if (result?.kind === "success") {
        setNotice({
          error: false,
          message: changeId ? copy.changeUndone : copy.runReverted,
        });
        if (!changeId) setConfirm(false);
      } else if (result && result.kind !== "cancelled") {
        setNotice({
          error: true,
          message:
            result.kind === "conflict"
              ? changeId
                ? copy.alreadyUndone
                : copy.alreadyReverted
              : copy.saveFailed,
        });
        reload();
      }
    } catch {
      if (!request.signal.aborted) setNotice({ error: true, message: copy.saveFailed });
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(undefined);
    }
  }

  const run = outcome?.kind === "success" ? outcome.data : undefined;
  const audit = run?.sampleAudit;
  const canRevert = audit?.changes.some((change) => !change.undone);
  return (
    <div className="grid gap-ui-16">
      <Button size="sm" asChild variant="ghost" className="w-fit">
        <a href={base}>{copy.back}</a>
      </Button>
      <RequestState outcome={outcome} reload={reload} />
      {run && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-ui-12">
            <div>
              <h2 className="text-3xl font-semibold tracking-tight">
                <bdi
                  dir="auto"
                  lang={contentLanguage(displayTextOr(audit?.title ?? "", copy.sample))}
                >
                  {displayTextOr(audit?.title ?? "", copy.sample)}
                </bdi>
              </h2>
            </div>
            <RunBadge status={run.status} />
          </header>
          {run.stopReason && (
            <Banner
              title={
                audit ? (
                  audit.approval === "requested" ? (
                    copy.waiting
                  ) : (
                    copy.stopped
                  )
                ) : (
                  <bdi dir="auto" lang={contentLanguage(displayText(run.stopReason))}>
                    {displayText(run.stopReason)}
                  </bdi>
                )
              }
            />
          )}
          <div className="grid min-w-0 items-start gap-ui-16 lg:grid-cols-2">
            <section className="grid gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-16">
              <h2 className="font-semibold">{copy.runStages}</h2>
              <ol className="grid gap-ui-8">
                {run.stages.map((stage, index) => (
                  <li
                    key={index}
                    className="flex flex-wrap items-center justify-between gap-ui-8 rounded-6 bg-surface-sunken p-ui-8"
                  >
                    <div>
                      <p className="ui-label">
                        {audit ? (copy.stages[index] ?? stage.name) : stage.name}
                      </p>
                      {stage.tool && (
                        <code dir="ltr" className="ui-caption text-text-secondary">
                          {stage.tool}
                        </code>
                      )}
                    </div>
                    <Badge
                      tone={
                        stage.status === "completed"
                          ? "success"
                          : stage.status === "failed"
                            ? "error"
                            : "plain"
                      }
                    >
                      {copy.stagesStatus[stage.status]}
                    </Badge>
                  </li>
                ))}
              </ol>
              <h2 className="font-semibold">{copy.approval}</h2>
              <p className="ui-body text-text-secondary">
                {audit ? copy.decisions[audit.approval] : copy.noApproval}
              </p>
            </section>
            <section className="grid gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-16">
              <h2 ref={changesHeading} tabIndex={-1} className="font-semibold">
                {copy.appliedChanges}
              </h2>
              <div role="status" className={notice && !notice.error ? undefined : "sr-only"}>
                {notice && !notice.error && (
                  <Banner
                    variant="success"
                    title={
                      <bdi dir="auto" lang={contentLanguage(notice.message)}>
                        {notice.message}
                      </bdi>
                    }
                  />
                )}
              </div>
              {notice?.error && !confirm && (
                <Banner
                  role="alert"
                  variant="error"
                  title={
                    <bdi dir="auto" lang={contentLanguage(notice.message)}>
                      {notice.message}
                    </bdi>
                  }
                />
              )}
              {audit?.changes.length ? (
                <ul className="grid gap-ui-8">
                  {audit.changes.map((change) => {
                    const localized =
                      change.id in copy.change
                        ? copy.change[change.id as keyof typeof copy.change]
                        : undefined;
                    const [label = change.label, before = change.before, after = change.after] =
                      localized ?? [];
                    return (
                      <li
                        key={change.id}
                        className="flex flex-wrap items-center justify-between gap-ui-8 rounded-6 bg-surface-sunken p-ui-8"
                      >
                        <div>
                          <p className="ui-label">
                            <bdi dir="auto" lang={contentLanguage(displayText(label))}>
                              {displayText(label)}
                            </bdi>
                          </p>
                          <p className="ui-caption text-text-secondary">
                            {change.undone ? before : after}
                          </p>
                        </div>
                        {change.undone ? (
                          <Badge tone="plain">{copy.undone}</Badge>
                        ) : (
                          <Button
                            size="sm"
                            aria-disabled={busy !== undefined || undefined}
                            aria-label={copy.undoLabel(isolateText(label))}
                            onClick={() => void undo(change.id)}
                          >
                            {copy.undo}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : run.appliedChanges.length ? (
                <ul className="list-disc ps-ui-20 ui-body">
                  {run.appliedChanges.map((change, index) => (
                    <li key={index}>
                      <bdi dir="auto" lang={contentLanguage(displayText(change))}>
                        {displayText(change)}
                      </bdi>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ui-body text-text-secondary">{copy.noChanges}</p>
              )}
              {(canRevert || confirm) && (
                <Dialog
                  open={confirm}
                  onOpenChange={(open) => {
                    if (active.current) return;
                    setNotice(undefined);
                    setConfirm(open);
                  }}
                  variant="destructive"
                  title={copy.revertTitle}
                  description={copy.revertDescription}
                  closeLabel={t.common.close}
                  restoreFocus={() => {
                    if (document.activeElement === document.body)
                      (revertTrigger.current ?? changesHeading.current)?.focus();
                  }}
                  trigger={
                    canRevert ? (
                      <Button
                        ref={revertTrigger}
                        className="w-fit"
                        size="md"
                        variant="danger"
                        aria-disabled={busy !== undefined || undefined}
                      >
                        {copy.revert}
                      </Button>
                    ) : undefined
                  }
                >
                  {(notice?.error || !canRevert) && (
                    <Banner
                      role="alert"
                      variant="error"
                      title={notice?.message ?? copy.alreadyReverted}
                    />
                  )}
                  <div className="flex flex-wrap gap-ui-8">
                    <Button
                      size="md"
                      aria-disabled={busy !== undefined || undefined}
                      onClick={() => {
                        if (!active.current) {
                          setNotice(undefined);
                          setConfirm(false);
                        }
                      }}
                    >
                      {t.common.cancel}
                    </Button>
                    <Button
                      size="md"
                      variant="danger"
                      aria-disabled={!canRevert || busy !== undefined || undefined}
                      onClick={() => {
                        if (canRevert) void undo();
                      }}
                    >
                      {copy.revertConfirm}
                    </Button>
                  </div>
                </Dialog>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
