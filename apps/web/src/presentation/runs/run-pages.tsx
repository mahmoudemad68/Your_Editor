"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRunStatus, AgentRunView } from "../../contracts/agent-port";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { RunHistoryEntry, SamplePromptSummary } from "../../contracts/history-port";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { Badge, StatusBadge } from "../ui/badge";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { SearchField, Select } from "../ui/fields";
import { EmptyState, ErrorState, Skeleton } from "../ui/surfaces";
import { ProjectSection, projectSectionBase } from "../workspace/project-section";
import { useWorkspace } from "../workspace/workspace-provider";

const statuses = {
  queued: "Queued",
  planning: "Planning",
  applying: "Applying changes",
  completed: "Applied",
  failed: "Failed",
  cancelled: "Stopped",
} as const;
const decisions = {
  approved: "Approved",
  requested: "Approval requested",
  "not-reached": "Approval not reached",
} as const;

export function RunPage({
  projectId,
  scenario,
  runId,
  prompts = false,
}: {
  projectId: string;
  scenario?: DemoScenarioSummary;
  runId?: string;
  prompts?: boolean;
}) {
  const { agent, mode } = useWorkspace();
  const base = `${projectSectionBase(projectId, mode.kind === "demo")}/runs`;
  const path = runId ? `${base}/${encodeURIComponent(runId)}` : prompts ? `${base}/prompts` : base;

  return (
    <ProjectSection projectId={projectId} currentPath={path} section="runs" scenario={scenario}>
      {() => {
        if (mode.kind === "live") {
          const availability = agent.availability.startFromPrompt;
          return (
            <div className="grid gap-ui-16">
              <h1 className="text-3xl font-semibold tracking-tight">AI runs</h1>
              <Banner
                title="AI editing is currently unavailable in the live workspace."
                description={
                  !availability.available && <code dir="ltr">{availability.reason}</code>
                }
              />
              <Button asChild size="md" className="w-fit">
                <a href={projectSectionBase(projectId, false) + "/editor"}>Open editor</a>
              </Button>
            </div>
          );
        }
        return runId ? (
          <RunDetail projectId={projectId} runId={runId} base={base} />
        ) : prompts ? (
          <PromptHistory projectId={projectId} base={base} />
        ) : (
          <RunList projectId={projectId} base={base} />
        );
      }}
    </ProjectSection>
  );
}

function useRunRequest<T>(load: (signal: AbortSignal) => Promise<CapabilityOutcome<T>>) {
  const [outcome, setOutcome] = useState<CapabilityOutcome<T>>();
  const [revision, setRevision] = useState(0);
  const reload = () => {
    setOutcome(undefined);
    setRevision((value) => value + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setOutcome(result);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setOutcome({
            kind: "error",
            message: "The request could not be completed.",
            retryable: true,
          });
      });
    return () => controller.abort();
  }, [load, revision]);
  return { outcome, setOutcome, reload };
}

function RequestState({
  outcome,
  reload,
}: {
  outcome: CapabilityOutcome<unknown> | undefined;
  reload: () => void;
}) {
  if (!outcome)
    return (
      <div role="status">
        <span className="sr-only">Loading sample history…</span>
        <Skeleton kind="list-row" />
      </div>
    );
  if (outcome.kind === "success") return null;
  return (
    <div role="alert">
      <ErrorState
        context="projects"
        title="Sample history unavailable"
        description={outcome.kind === "cancelled" ? "The request was cancelled." : outcome.message}
        action={
          <Button size="md" onClick={reload}>
            Retry
          </Button>
        }
      />
    </div>
  );
}

function RunBadge({ status }: { status: AgentRunStatus }) {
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
      label={statuses[status]}
    />
  );
}

function RunList({ projectId, base }: { projectId: string; base: string }) {
  const { history } = useWorkspace();
  const load = useCallback(
    (signal: AbortSignal) => history.listRuns(projectId, { signal }),
    [history, projectId],
  );
  const { outcome, reload } = useRunRequest<readonly RunHistoryEntry[]>(load);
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
          <h1 className="text-3xl font-semibold tracking-tight">AI run history</h1>
          <p className="ui-body mt-ui-8 text-text-secondary">
            Review stages, approvals and changes from sample runs.
          </p>
        </div>
        <Button asChild size="md">
          <a href={`${base}/prompts`}>Prompt history</a>
        </Button>
      </header>
      <div className="flex flex-wrap items-end gap-ui-12">
        <div className="min-w-0 flex-1 basis-48">
          <SearchField
            label="Search runs"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Select
          label="Run status"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        >
          <option value="all">All statuses</option>
          {Object.entries(statuses).map(([key, label]) => (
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
                      {run.summary}
                    </a>
                  </h2>
                  <p className="overflow-anywhere ui-caption text-text-secondary">
                    <bdi dir="ltr" className="font-mono">
                      {run.runId}
                    </bdi>
                    {run.approval && ` · ${decisions[run.approval]}`}
                    {run.appliedCount !== undefined && ` · ${run.appliedCount} applied changes`}
                  </p>
                </div>
                <RunBadge status={run.status} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            context="search"
            title="No matching runs"
            description="Change the search or status filter."
          />
        ))}
    </div>
  );
}

function PromptHistory({ projectId, base }: { projectId: string; base: string }) {
  const { history } = useWorkspace();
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
        <a href={base}>Back to run history</a>
      </Button>
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Prompt history</h1>
        <p className="ui-body mt-ui-8 text-text-secondary">
          Authored sample intent summaries from this demo scenario.
        </p>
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
                  {prompt.title}
                </a>
              </h2>
              <p className="ui-body text-text-secondary">{prompt.intent}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunDetail({ projectId, runId, base }: { projectId: string; runId: string; base: string }) {
  const { agent, history } = useWorkspace();
  const load = useCallback(
    (signal: AbortSignal) => agent.readRun(projectId, runId, { signal }),
    [agent, projectId, runId],
  );
  const { outcome, setOutcome, reload } = useRunRequest<AgentRunView>(load);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<{ error: boolean; message: string }>();
  const active = useRef<AbortController | null>(null);
  const changesHeading = useRef<HTMLHeadingElement>(null);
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
        setOutcome(result);
        setNotice({
          error: false,
          message: changeId ? "Sample change undone." : "Sample run reverted.",
        });
        changesHeading.current?.focus();
      } else if (result && result.kind !== "cancelled")
        setNotice({ error: true, message: result.message });
    } catch {
      if (!request.signal.aborted)
        setNotice({ error: true, message: "The sample change could not be undone." });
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
        <a href={base}>Back to run history</a>
      </Button>
      <RequestState outcome={outcome} reload={reload} />
      {run && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-ui-12">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">
                {audit?.title ?? "Sample run"}
              </h1>
              <p className="ui-caption mt-ui-8 text-text-secondary">
                <bdi dir="ltr" className="font-mono">
                  {run.runId}
                </bdi>
              </p>
            </div>
            <RunBadge status={run.status} />
          </header>
          {run.stopReason && <Banner title={run.stopReason} />}
          <div className="grid min-w-0 items-start gap-ui-16 lg:grid-cols-2">
            <section className="grid gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-16">
              <h2 className="font-semibold">Run stages</h2>
              <ol className="grid gap-ui-8">
                {run.stages.map((stage, index) => (
                  <li
                    key={index}
                    className="flex flex-wrap items-center justify-between gap-ui-8 rounded-6 bg-surface-sunken p-ui-8"
                  >
                    <div>
                      <p className="ui-label">{stage.name}</p>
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
                      {stage.status[0]?.toUpperCase()}
                      {stage.status.slice(1)}
                    </Badge>
                  </li>
                ))}
              </ol>
              <h2 className="font-semibold">Approval</h2>
              <p className="ui-body text-text-secondary">
                {audit ? decisions[audit.approval] : "No approval decision recorded."}
              </p>
            </section>
            <section className="grid gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-16">
              <h2 ref={changesHeading} tabIndex={-1} className="font-semibold">
                Applied changes
              </h2>
              <p role="status" className="sr-only">
                {notice && !notice.error ? notice.message : ""}
              </p>
              {notice && (
                <Banner
                  role={notice.error ? "alert" : undefined}
                  variant={notice.error ? "error" : "success"}
                  title={notice.message}
                />
              )}
              {audit?.changes.length ? (
                <ul className="grid gap-ui-8">
                  {audit.changes.map((change) => (
                    <li
                      key={change.id}
                      className="flex flex-wrap items-center justify-between gap-ui-8 rounded-6 bg-surface-sunken p-ui-8"
                    >
                      <div>
                        <p className="ui-label">{change.label}</p>
                        <p className="ui-caption text-text-secondary">
                          {change.undone ? change.before : change.after}
                        </p>
                      </div>
                      {change.undone ? (
                        <Badge tone="plain">Undone</Badge>
                      ) : (
                        <Button
                          size="sm"
                          disabled={busy !== undefined && busy !== change.id}
                          loading={busy === change.id}
                          aria-label={`Undo ${change.label}`}
                          onClick={() => void undo(change.id)}
                        >
                          Undo
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : run.appliedChanges.length ? (
                <ul className="list-disc ps-ui-20 ui-body">
                  {run.appliedChanges.map((change, index) => (
                    <li key={index}>{change}</li>
                  ))}
                </ul>
              ) : (
                <p className="ui-body text-text-secondary">No changes applied.</p>
              )}
              {canRevert && (
                <Dialog
                  open={confirm}
                  onOpenChange={setConfirm}
                  variant="destructive"
                  title="Revert sample run?"
                  description="Restore the before values for all remaining changes in this archived sample."
                  trigger={
                    <Button
                      className="w-fit"
                      size="md"
                      variant="danger"
                      disabled={busy !== undefined}
                    >
                      Revert run
                    </Button>
                  }
                  confirm={{ label: "Revert sample run", onConfirm: () => void undo() }}
                />
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
