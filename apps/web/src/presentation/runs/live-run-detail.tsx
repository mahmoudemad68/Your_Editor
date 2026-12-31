"use client";

import { ArrowLeft, Ban, CircleAlert, CircleCheck, LoaderCircle, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRunEvent } from "../../agent-run-contract";
import {
  agentRunStatus,
  type AgentRunView,
  type RunRefusal,
  type SkippedStage,
} from "../../contracts/agent-port";
import { useMessages } from "../i18n";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { ErrorState, Skeleton } from "../ui/surfaces";
import { useWorkspace } from "../workspace/workspace-provider";
import {
  isAccessDenied,
  runDate,
  runReadError,
  runReasonText,
  runRequestError,
  stepLabel,
} from "./live-run-copy";
import { RunBadge } from "./run-badge";
import { RunResult } from "./run-result";
import { applyRunEvent, type RunStep } from "./run-steps";
import { useRunRequest } from "./use-run-request";
import { TargetFields, useTargetFields } from "./target-fields";
import { openPath, useStartRun } from "./use-start-run";

type Progress = {
  readonly steps: readonly RunStep[];
  readonly state: AgentRunEvent["state"] | null;
  readonly connection: "open" | "reconnecting" | "closed";
};
const NO_PROGRESS: Progress = { steps: [], state: null, connection: "open" };

const isTerminal = (state: AgentRunEvent["state"]) =>
  state === "Completed" || state === "Failed" || state === "Cancelled";

const stepIcons = {
  running: { Icon: LoaderCircle, tone: "text-status-info-text" },
  completed: { Icon: CircleCheck, tone: "text-status-success-text" },
  failed: { Icon: CircleAlert, tone: "text-status-danger-text" },
  cancelled: { Icon: Ban, tone: "text-text-secondary" },
} as const;

/** Only a short-form run is refused for its platform or length, and only such a run leaves stages out.
 * The run view does not say more about the kind of a run. */
const isShortForm = ({ refusal, skippedStages }: AgentRunView) =>
  skippedStages !== undefined || (refusal !== undefined && refusal.code !== "revision_refused");

/** Starts the run again. A short-form run needs its platform and length, and any other run on a
 * timeline needs the choice that it is none. */
function RetryRun({
  shortForm,
  refusal,
  timelineId,
  starting,
  start,
}: {
  shortForm: boolean;
  refusal: RunRefusal | undefined;
  timelineId: string | undefined;
  starting: boolean;
  start: ReturnType<typeof useStartRun>["start"];
}) {
  const { liveRuns: copy } = useMessages();
  const fields = useTargetFields(
    {
      platform: refusal?.platform ?? "",
      seconds: refusal?.requestedDurationUs
        ? String(Number(refusal.requestedDurationUs) / 1_000_000)
        : "",
    },
    { always: shortForm, library: true },
  );
  return (
    <form
      noValidate
      aria-label={copy.retry}
      className="grid gap-ui-12"
      onSubmit={(event) => {
        event.preventDefault();
        const read = timelineId ? fields.read() : {};
        if (read) void start(timelineId, read.target);
      }}
    >
      {timelineId ? <TargetFields state={fields} /> : null}
      <Button
        type="submit"
        size="md"
        className="justify-self-start"
        icon={<RotateCcw size={16} />}
        loading={starting}
      >
        {starting ? copy.starting : copy.retry}
      </Button>
    </form>
  );
}

/** One real agent run: recorded steps as they arrive, cancel, stop reason, retry and result. */
export function LiveRunDetail({
  projectId,
  runId,
  navigate = openPath,
}: {
  projectId: string;
  runId: string;
  navigate?: (path: string) => void;
}) {
  const { agent } = useWorkspace();
  const t = useMessages();
  const copy = t.liveRuns;
  const heading = useRef<HTMLHeadingElement>(null);
  const load = useCallback(
    (signal: AbortSignal) => agent.readRun(projectId, runId, { signal }),
    [agent, projectId, runId],
  );
  const { outcome, reload } = useRunRequest<AgentRunView>(load);
  const [progress, setProgress] = useState(NO_PROGRESS);
  const [cancelled, setCancelled] = useState<AgentRunView>();
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancelRequest = useRef<AbortController | null>(null);
  const { start, starting, error: startError } = useStartRun(projectId, navigate);

  // The run record owns the stop reason and the result, so read it again when the stream reports
  // the end of the run, and whenever the stream drops.
  const refresh = useRef(reload);
  useEffect(() => {
    refresh.current = reload;
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setProgress(NO_PROGRESS);
    return agent.subscribeRun?.(projectId, runId, {
      event(event) {
        setProgress((previous) => ({
          steps: applyRunEvent(previous.steps, event),
          state: event.state,
          connection: "open",
        }));
        if (isTerminal(event.state)) refresh.current();
      },
      connection(connection) {
        setProgress((previous) => ({ ...previous, connection }));
        if (connection !== "open") refresh.current();
      },
    });
  }, [agent, attempt, projectId, runId]);
  useEffect(() => () => cancelRequest.current?.abort(), []);

  const read = outcome?.kind === "success" ? outcome.data : undefined;
  const run = cancelled ?? read;
  const denied = isAccessDenied(outcome);
  // A failed background refresh must not replace a run that is already on screen, unless it shows
  // that the user may no longer see that run.
  const lastRun = useRef<AgentRunView | undefined>(undefined);
  if (denied) lastRun.current = undefined;
  else if (run) lastRun.current = run;
  const shown = denied ? undefined : (run ?? lastRun.current);
  const failure =
    outcome && outcome.kind !== "success" ? runReadError(outcome, t.language) : undefined;
  // The run on screen always has a state, also when no step has arrived and the last read failed.
  const execution = shown?.execution;
  // Either source can be ahead of the other; a terminal state is final in both.
  const state =
    execution && (isTerminal(execution.state) || !progress.state)
      ? execution.state
      : progress.state;
  const status = state ? agentRunStatus(state) : undefined;
  const finished = state !== null && state !== undefined && isTerminal(state);
  const lastStep = progress.steps.at(-1);

  /** Reads the run again and follows its steps from the first one. */
  function reopen() {
    if (denied) setCancelled(undefined);
    reload();
    setAttempt((value) => value + 1);
  }

  async function cancel() {
    if (cancelRequest.current) return;
    const controller = new AbortController();
    cancelRequest.current = controller;
    setCancelling(true);
    setCancelError(null);
    const result = await agent.cancelRun(projectId, runId, { signal: controller.signal });
    if (controller.signal.aborted) return;
    cancelRequest.current = null;
    setCancelling(false);
    if (result.kind === "success") {
      setCancelled(result.data);
      // The cancel button is gone now, so keep keyboard focus on this run.
      heading.current?.focus();
    } else setCancelError(runRequestError(result, t.language));
  }

  return (
    <div className="grid gap-ui-16 pt-ui-8">
      <Button size="sm" asChild variant="ghost" className="w-fit">
        <a href={`/projects/${encodeURIComponent(projectId)}/runs`}>
          <ArrowLeft aria-hidden="true" size={16} strokeWidth={1.5} className="ui-mirror-rtl" />
          {copy.back}
        </a>
      </Button>
      {!shown && !outcome && (
        <div role="status">
          <span className="sr-only">{copy.loading}</span>
          <Skeleton kind="card" />
        </div>
      )}
      {!shown && failure && (
        <div role="alert">
          <ErrorState
            context="projects"
            title={failure.title}
            description={failure.description}
            action={
              <div className="flex flex-wrap justify-center gap-ui-8">
                {outcome?.kind === "unauthenticated" && (
                  <Button size="md" asChild variant="primary">
                    <a
                      href={`/sign-in?returnTo=${encodeURIComponent(`/projects/${projectId}/runs/${runId}`)}`}
                    >
                      {t.project.signInAgain}
                    </a>
                  </Button>
                )}
                <Button size="md" onClick={reopen}>
                  {t.common.retry}
                </Button>
              </div>
            }
          />
        </div>
      )}
      {shown?.execution && status && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-ui-12">
            <div className="grid min-w-0 gap-ui-4">
              <h2
                ref={heading}
                tabIndex={-1}
                className="text-latin-heading-2 font-semibold tracking-tight"
              >
                {copy.run}
              </h2>
              <p className="ui-body text-text-secondary">
                <time dateTime={new Date(Number(shown.execution.createdAt)).toISOString()}>
                  {copy.startedAt(runDate(shown.execution.createdAt, t.locale))}
                </time>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-ui-8">
              <RunBadge status={status} label={copy.status[status]} />
              {!finished && (
                <Button size="md" loading={cancelling} onClick={() => void cancel()}>
                  {cancelling ? copy.cancelling : copy.cancel}
                </Button>
              )}
            </div>
          </header>
          <p role="status" className="sr-only">
            {finished
              ? `${copy.run}: ${copy.status[status]}`
              : lastStep
                ? `${stepLabel(lastStep, copy)}: ${copy.stepStatus[lastStep.status]}`
                : ""}
          </p>
          {failure && !cancelled && (
            <Banner
              role="alert"
              variant="warning"
              title={failure.title}
              description={failure.description}
            >
              <Button size="md" className="mt-ui-8" onClick={reload}>
                {t.common.retry}
              </Button>
            </Banner>
          )}
          {cancelError && (
            <Banner
              role="alert"
              variant="error"
              title={copy.cancelFailed}
              description={cancelError}
            />
          )}
          {(status === "failed" || status === "cancelled") && (
            <>
              <Banner
                variant={status === "failed" ? "error" : "info"}
                title={status === "failed" ? copy.failedTitle : copy.cancelledTitle}
                description={runReasonText(shown, t.language)}
              />
              <RetryRun
                // The reason arrives after the end of the run. The form then starts with its values.
                key={JSON.stringify(shown.refusal ?? null)}
                shortForm={isShortForm(shown)}
                refusal={shown.refusal}
                timelineId={shown.execution.source?.timelineId}
                starting={starting}
                start={start}
              />
            </>
          )}
          {startError && (
            <Banner
              role="alert"
              variant="error"
              title={copy.startFailed}
              description={startError}
            />
          )}
          {shown.execution.state === "Completed" && (
            <RunResult
              projectId={projectId}
              renderJobId={shown.execution.renderJobId}
              timelineId={shown.execution.source?.timelineId ?? null}
            />
          )}
          {finished && shown.skippedStages && shown.skippedStages.length > 0 && (
            <SkippedStages skipped={shown.skippedStages} />
          )}
          <section
            aria-labelledby="run-steps"
            className="grid gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-16"
          >
            <h3 id="run-steps" className="font-semibold">
              {copy.steps}
            </h3>
            {!finished && progress.connection === "reconnecting" && (
              <p className="ui-caption text-text-secondary">{copy.reconnecting}</p>
            )}
            {progress.connection === "closed" && (
              <Banner variant="warning" role="status" title={copy.updatesStopped}>
                <Button size="md" className="mt-ui-8" onClick={reopen}>
                  {copy.refresh}
                </Button>
              </Banner>
            )}
            {progress.steps.length === 0 ? (
              <p className="ui-body text-text-secondary">{copy.stepsWaiting}</p>
            ) : (
              <ol className="grid gap-ui-8">
                {progress.steps.map((step) => (
                  <RunStepItem key={step.key} step={step} />
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** What the result went without. Missing captions, music or B-roll that were asked for need attention. */
function SkippedStages({ skipped }: { skipped: readonly SkippedStage[] }) {
  const copy = useMessages().liveRuns;
  const incomplete = skipped.some(
    (s) => ["captions", "music", "broll"].includes(s.stage) && s.reason !== "not_requested",
  );
  return (
    <Banner role="status" variant={incomplete ? "warning" : "info"} title={copy.skippedTitle}>
      <ul className="mt-ui-4 grid gap-ui-4">
        {skipped.map(({ stage, reason }) => (
          <li key={stage} className="ui-label font-normal">
            {`${copy.editStages[stage]}: ${
              reason === "tool_rejected" && (stage === "music" || stage === "broll")
                ? copy.libraryRejected[stage]
                : copy.skipReasons[reason]
            }`}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

function RunStepItem({ step }: { step: RunStep }) {
  const t = useMessages();
  const copy = t.liveRuns;
  const { Icon, tone } = stepIcons[step.status];
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-ui-8 rounded-6 bg-surface-sunken p-ui-8">
      <div className="flex min-w-0 items-center gap-ui-8">
        <Icon
          aria-hidden="true"
          size={20}
          strokeWidth={1.5}
          className={`shrink-0 ${tone} ${step.status === "running" ? "motion-safe:animate-spin" : ""}`}
        />
        <div className="min-w-0">
          <p className="ui-label">{stepLabel(step, copy)}</p>
          {step.tool && (
            <code dir="ltr" className="overflow-anywhere ui-caption text-text-secondary">
              {step.tool}
            </code>
          )}
        </div>
      </div>
      <p className="ui-caption text-text-secondary">
        {copy.stepStatus[step.status]}
        {" · "}
        <time dateTime={new Date(step.startedAtMs).toISOString()}>
          {new Intl.DateTimeFormat(t.locale, { timeStyle: "medium" }).format(step.startedAtMs)}
        </time>
      </p>
    </li>
  );
}
