"use client";

import { usePreferences } from "../i18n";
import { localizeCapabilityMessage, localizeEditorError } from "./capability-copy";
import { contentLanguage } from "../text/content-language";
import { useEditorCopy } from "./copy";

import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  Clock,
  LoaderCircle,
  MessageSquare,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type {
  AgentPort,
  AgentRunBrief,
  AgentRunView,
  AgentStageStatus,
} from "../../contracts/agent-port";
import type { AgentRunTarget } from "../../agent-run-contract";
import { platformPreset } from "../../contracts/platform-presets";
import { useMessages } from "../i18n";
import { LiveRunStart } from "../runs/live-run-start";
import { TargetFields, useTargetFields } from "../runs/target-fields";
import { cn } from "../cn";
import { displayText, isolateText } from "../text/display-text";
import { Badge } from "../ui/badge";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Textarea } from "../ui/fields";
import { useDemoLink } from "./demo-link";
import type { EditorController } from "./use-editor-controller";

const STAGE: Record<AgentStageStatus, { label: string; icon: ReactNode; className: string }> = {
  pending: { label: "Pending", icon: <Clock size={16} />, className: "text-text-secondary" },
  running: {
    label: "Running",
    icon: <LoaderCircle size={16} className="motion-safe:animate-spin" />,
    className: "text-status-info-text",
  },
  "needs-approval": {
    label: "Needs approval",
    icon: <TriangleAlert size={16} />,
    className: "text-status-warning-text",
  },
  completed: {
    label: "Done",
    icon: <CircleCheck size={16} />,
    className: "text-status-success-text",
  },
  failed: {
    label: "Failed",
    icon: <CircleAlert size={16} />,
    className: "text-status-danger-text",
  },
  skipped: { label: "Skipped", icon: <CircleSlash size={16} />, className: "text-text-muted" },
};

/** Figma "AI Message". */
export function AiMessage({ from, children }: { from: "user" | "assistant"; children: ReactNode }) {
  const copyText = useEditorCopy();
  return (
    <li
      className={cn(
        "grid gap-ui-4 rounded-8 border p-ui-8",
        from === "user"
          ? "border-border-default bg-surface-raised"
          : "border-status-ai-text/50 bg-status-ai-surface",
      )}
    >
      <p
        className={cn(
          "ui-label flex items-center gap-ui-4",
          from === "assistant" && "text-status-ai-text",
        )}
      >
        {from === "user" ? (
          <MessageSquare size={14} aria-hidden="true" />
        ) : (
          <Sparkles size={14} aria-hidden="true" />
        )}
        {from === "user" ? copyText("You") : copyText("Editing assistant (simulated)")}
      </p>
      <div className="text-sm wrap-anywhere">{children}</div>
    </li>
  );
}

/** Figma "AI Plan step". */
export function AiPlanStep({
  name,
  tool,
  status,
}: {
  name: string;
  tool: string | null;
  status: AgentStageStatus;
}) {
  const copyText = useEditorCopy();
  const stage = STAGE[status];
  return (
    <li
      data-status={status}
      className={cn(
        "flex items-start gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-8",
        status === "needs-approval" && "border-status-warning-text bg-status-warning-surface",
      )}
    >
      <span aria-hidden="true" className={cn("mt-0.5", stage.className)}>
        {stage.icon}
      </span>
      <span className="grid min-w-0">
        <bdi dir="auto" lang={contentLanguage(name)} className="ui-label">
          {displayText(name)}
        </bdi>
        <span className={cn("ui-caption", stage.className)}>
          {copyText(stage.label)}
          {tool ? (
            <span className="text-text-muted">
              {" · "}
              <bdi dir="auto" lang={contentLanguage(tool)}>
                {displayText(tool)}
              </bdi>
            </span>
          ) : null}
        </span>
      </span>
    </li>
  );
}

const ACTIVE = new Set<AgentRunView["status"]>(["queued", "planning", "applying"]);

function statusMessage(run: AgentRunView | null, applied: boolean): string {
  if (!run) return "";
  switch (run.status) {
    case "queued":
    case "planning":
      return "Planning the sample edit…";
    case "awaiting-approval":
      return "The plan is ready. Review it, then approve or revise.";
    case "applying":
      return "Applying the approved sample plan…";
    case "completed":
      return applied
        ? "Sample changes applied."
        : "The plan finished without changing the timeline.";
    case "failed":
      return run.stopReason
        ? isolateText(run.stopReason)
        : "The sample plan failed. No changes were applied.";
    case "cancelled":
      return run.stopReason ? isolateText(run.stopReason) : "The plan was cancelled.";
  }
}

function DemoEntry() {
  const copyText = useEditorCopy();
  const demoHref = useDemoLink();
  return demoHref ? (
    <p>
      <a
        href={demoHref}
        className="ui-label inline-flex min-h-ui-28 items-center underline underline-offset-4"
      >
        {copyText("Explore AI editing in the demo workspace")}
      </a>
    </p>
  ) : null;
}

/** Runs of the live editor have no written request yet, so the fields say everything. */
function LiveAssistant({
  projectId,
  controller,
  blocked,
}: {
  projectId: string;
  controller: EditorController;
  blocked: string | null;
}) {
  const copyText = useEditorCopy();
  const { assistant } = useMessages().liveRuns;
  return (
    <div className="grid gap-ui-12 p-ui-12">
      <h2 className="text-sm font-semibold">{copyText("AI assistant")}</h2>
      <p className="ui-body text-text-secondary">{assistant.intro}</p>
      <Banner variant="info" title={assistant.plannerTitle} description={assistant.plannerBody} />
      <LiveRunStart
        projectId={projectId}
        timelineId={controller.stored?.timeline.id}
        loading={controller.loading}
        blocked={blocked}
      />
      <DemoEntry />
    </div>
  );
}

function LiveUnavailable({ agent }: { agent: AgentPort | null }) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const availability = agent?.availability.startFromPrompt;
  const message =
    availability && !availability.available
      ? localizeCapabilityMessage(
          availability.message,
          language,
          undefined,
          availability.parameters,
        )
      : copyText("AI planning is not configured for this workspace.");
  const reason =
    availability && !availability.available ? availability.reason : "PLANNER_NOT_CONFIGURED";
  return (
    <div className="grid gap-ui-12 p-ui-12">
      <h2 className="text-sm font-semibold">{copyText("AI assistant")}</h2>
      <Banner
        variant="info"
        title={copyText("AI editing is not available here")}
        description={message}
        data-reason={reason}
      />
      <p className="ui-caption text-text-secondary">
        {copyText("Reason code") + " "}
        <code className="timecode" lang="en" dir="ltr">
          {reason}
        </code>
        .{" "}
        {copyText(
          "The live editor never shows simulated plans. Manual trim, split, captions and rendering keep working.",
        )}
      </p>
      <DemoEntry />
    </div>
  );
}

export function AiAssistant({
  mode,
  agent,
  projectId,
  controller,
  targetLabel,
  runBlocked,
}: {
  mode: "live" | "demo";
  agent: AgentPort | null;
  projectId: string;
  controller: EditorController;
  targetLabel: string;
  /** Why a live run cannot start now. */
  runBlocked: string | null;
}) {
  if (mode === "live" && agent?.availability.startRun?.available)
    return <LiveAssistant projectId={projectId} controller={controller} blocked={runBlocked} />;
  if (mode === "live" || !agent || !agent.availability.startFromPrompt.available)
    return <LiveUnavailable agent={agent} />;
  return (
    <DemoAssistant
      agent={agent}
      projectId={projectId}
      controller={controller}
      targetLabel={targetLabel}
    />
  );
}

/** The format of a run that has a target. The frame follows from the platform. */
function briefOf(target: AgentRunTarget | undefined): AgentRunBrief | undefined {
  const preset = target && platformPreset(target.platform);
  return preset
    ? {
        platform: preset.id,
        aspectRatio: preset.aspect,
        durationSeconds: Number(target.durationUs) / 1_000_000,
      }
    : undefined;
}

interface Turn {
  id: number;
  prompt: string;
}

function DemoAssistant({
  agent,
  projectId,
  controller,
  targetLabel,
}: {
  agent: AgentPort;
  projectId: string;
  controller: EditorController;
  targetLabel: string;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  // The sample instruction and the fields ask for the same video. Only the fields set its length.
  const [prompt, setPrompt] = useState("Make a 45-second Reel");
  const targetFields = useTargetFields({ platform: "reels", seconds: "45" });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [run, setRun] = useState<AgentRunView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [revising, setRevising] = useState(false);
  const [applied, setApplied] = useState(false);
  const [undone, setUndone] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const adopted = useRef<string | null>(null);
  const approveReasonId = useId();
  const { stored } = controller;

  useEffect(() => () => controllerRef.current?.abort(), []);

  // Follow an active run until it waits for approval or ends.
  const runId = run?.runId;
  const runStatus = run?.status;
  useEffect(() => {
    if (!runId || !runStatus || !ACTIVE.has(runStatus)) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      const outcome = await agent.readRun(projectId, runId, { signal: abort.signal });
      if (abort.signal.aborted) return;
      if (outcome.kind === "success") setRun(outcome.data);
      else if (outcome.kind !== "cancelled")
        setError(
          localizeEditorError(
            outcome.message,
            language,
            outcome.kind === "unavailable" ? outcome.parameters : undefined,
          ),
        );
    }, 200);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [agent, projectId, runId, runStatus, run, language]);

  // A completed run changed the saved sample timeline: read it back instead of assuming.
  useEffect(() => {
    if (!run || run.status !== "completed" || adopted.current === run.runId) return;
    adopted.current = run.runId;
    const changed = run.appliedChanges.length > 0;
    setApplied(changed);
    if (changed) void controller.adoptExternalChange("ai");
  }, [run, controller]);

  async function start(text: string, brief: AgentRunBrief | undefined) {
    if (!stored || working) return;
    controllerRef.current?.abort();
    const abort = new AbortController();
    controllerRef.current = abort;
    setWorking(true);
    setError(null);
    setApplied(false);
    setUndone(false);
    setTurns((list) => [...list, { id: list.length + 1, prompt: text }]);
    const outcome = await agent.startFromPrompt(
      projectId,
      {
        prompt: text,
        ...(brief ? { brief } : {}),
        timelineId: stored.timeline.id,
        stateSha256: stored.stateSha256,
        requireApproval: true,
      },
      { signal: abort.signal },
    );
    if (abort.signal.aborted) return;
    setWorking(false);
    if (outcome.kind === "success") {
      setRun(outcome.data);
      setRevising(false);
    } else if (outcome.kind !== "cancelled")
      setError(
        localizeEditorError(
          outcome.message,
          language,
          outcome.kind === "unavailable" ? outcome.parameters : undefined,
        ),
      );
  }

  async function approve() {
    if (!run || controller.blockReason("history")) return;
    setWorking(true);
    setError(null);
    const outcome = await agent.approveRun(projectId, run.runId);
    setWorking(false);
    if (outcome.kind === "success") setRun(outcome.data);
    else if (outcome.kind !== "cancelled")
      setError(
        localizeEditorError(
          outcome.message,
          language,
          outcome.kind === "unavailable" ? outcome.parameters : undefined,
        ),
      );
  }

  async function revise() {
    if (!run) return;
    if (run.status === "awaiting-approval" || ACTIVE.has(run.status)) {
      const outcome = await agent.cancelRun(projectId, run.runId);
      if (outcome.kind === "success") setRun(outcome.data);
    }
    setPrompt("Keep it under 45 seconds and start with the strongest line");
    setRevising(true);
  }

  async function undo() {
    const ok = await controller.step("undo");
    if (ok) {
      setUndone(true);
      setApplied(false);
    }
  }

  const waiting = run?.status === "awaiting-approval";
  // Approving applies the plan to the saved sample timeline, so it follows the editing guard.
  const approveReason = waiting ? controller.blockReason("history") : null;
  const composerVisible = !run || revising || run.status === "failed" || run.status === "cancelled";

  return (
    <div className="grid gap-ui-12 p-ui-12">
      <div className="flex items-center gap-ui-8">
        <h2 className="text-sm font-semibold">{copyText("AI assistant")}</h2>
        <Badge tone="warning">{copyText("Simulated")}</Badge>
      </div>
      <p className="ui-caption text-text-secondary">
        {copyText(
          "Scripted demo plans. Summaries are authored; no model runs and no prompt is stored. Target:",
        )}{" "}
        <strong>{targetLabel}</strong>.
      </p>
      <ol aria-label={copyText("Conversation")} className="grid gap-ui-8">
        {turns.map((turn, index) => (
          <li key={turn.id} className="contents">
            <ol className="grid gap-ui-8">
              <AiMessage from="user">
                <bdi dir="auto" lang={contentLanguage(turn.prompt)}>
                  {displayText(turn.prompt)}
                </bdi>
              </AiMessage>
              {index === turns.length - 1 && run ? (
                <AiMessage from="assistant">
                  <ul className="list-disc ps-ui-16">
                    {/* Plan lines are run content: isolate each one (QA-UII1-4). */}
                    {run.planSummary.map((line) => (
                      <li key={line}>
                        <bdi dir="auto" lang={contentLanguage(line)}>
                          {displayText(line)}
                        </bdi>
                      </li>
                    ))}
                  </ul>
                </AiMessage>
              ) : null}
            </ol>
          </li>
        ))}
      </ol>
      {run ? (
        <section aria-label={copyText("Plan")} className="grid gap-ui-8">
          <ol className="grid gap-ui-8">
            {run.stages.map((stage) => (
              <AiPlanStep key={stage.name} {...stage} />
            ))}
          </ol>
          <p role="status" className="ui-caption text-text-secondary">
            <bdi dir="auto" lang={contentLanguage(copyText(statusMessage(run, applied)))}>
              {copyText(statusMessage(run, applied))}
            </bdi>
          </p>
          {approveReason ? (
            <p id={approveReasonId} className="ui-caption text-status-warning-text">
              {copyText(approveReason)}
            </p>
          ) : null}
          {waiting ? (
            <div className="flex flex-wrap gap-ui-8">
              <Button
                variant="primary"
                size="sm"
                loading={working}
                disabled={Boolean(approveReason)}
                aria-describedby={approveReason ? approveReasonId : undefined}
                onClick={() => void approve()}
              >
                {copyText("Approve plan")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={working}
                onClick={() => void revise()}
              >
                {copyText("Revise")}
              </Button>
            </div>
          ) : null}
          {run.status === "completed" && applied ? (
            <div className="grid gap-ui-8 rounded-8 border border-status-ai-text/50 bg-status-ai-surface p-ui-8">
              <p className="ui-label text-status-ai-text">
                {copyText("Applied changes (simulated)")}
              </p>
              <ul className="list-disc ps-ui-16 text-sm">
                {run.appliedChanges.map((line) => (
                  <li key={line}>
                    <bdi dir="auto" lang={contentLanguage(line)}>
                      {displayText(line)}
                    </bdi>
                  </li>
                ))}
              </ul>
              <p className="ui-caption text-text-secondary">
                {copyText("Changed clips are marked “AI” on the timeline.")}
              </p>
              <Button
                variant="secondary"
                size="sm"
                disabled={Boolean(controller.blockReason("history")) || controller.undoDepth === 0}
                onClick={() => void undo()}
              >
                {copyText("Undo AI changes")}
              </Button>
            </div>
          ) : null}
          {undone ? (
            <p className="ui-caption text-text-secondary">
              {copyText("AI changes undone. The sample timeline is back to its saved original.")}
            </p>
          ) : null}
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="ui-caption text-status-danger-text">
          <bdi dir="auto" lang={contentLanguage(error)}>
            {error}
          </bdi>
        </p>
      ) : null}
      {composerVisible ? (
        <form
          noValidate
          className="grid gap-ui-8"
          onSubmit={(event) => {
            event.preventDefault();
            const text = prompt.trim();
            if (!text || !stored || working) return;
            const read = targetFields.read();
            if (read) void start(text, briefOf(read.target));
          }}
        >
          <Textarea
            label={revising ? copyText("Revision") : copyText("Instruction")}
            rows={3}
            value={prompt}
            lang={contentLanguage(prompt)}
            dir="auto"
            maxLength={2000}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <TargetFields state={targetFields} />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={working}
            disabled={!stored || controller.conflict || prompt.trim().length === 0}
          >
            {revising ? copyText("Send revision") : copyText("Plan edit")}
          </Button>
        </form>
      ) : null}
      {!run ? (
        <p className="ui-caption flex items-center gap-ui-4 text-text-muted">
          <CircleDashed size={14} aria-hidden="true" />
          {" " + copyText("Nothing changes until you approve a plan.") + " "}
        </p>
      ) : null}
    </div>
  );
}
