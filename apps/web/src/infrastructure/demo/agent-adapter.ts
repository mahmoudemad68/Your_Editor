import type { SampleRunArchive } from "./run-archive";
import { AVAILABLE, notFound, success } from "../../contracts/capability-outcome";
import type { AgentPort, AgentRunView } from "../../contracts/agent-port";
import type { DemoActivity } from "./activity";
import type { DemoFixture } from "./fixtures";
import { copy, demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";
import type { DemoTimelineState } from "./timeline-state";

const MAX_PROMPT = 2000;
const TERMINAL = new Set<AgentRunView["status"]>(["completed", "failed", "cancelled"]);

interface SimulatedRun {
  view: AgentRunView;
  stop: () => void;
  /** Index of the stage that waits for approval, or null when the run needs none. */
  gate: number | null;
}

/** First stage that changes the timeline: the planning stages come before it. */
const FIRST_CHANGE_STAGE = 2;

/**
 * Scripted agent: replays the fixture's authored plan stage by stage. The prompt text selects
 * nothing and is not stored; no inference happens. A completed run moves the sample timeline to
 * its prepared after-state, the only change the demo can show truthfully.
 */
export function createDemoAgentAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  timelines: DemoTimelineState,
  activity: DemoActivity,
  archive: SampleRunArchive,
): AgentPort {
  const runs = new Map<string, SimulatedRun>();
  let clock = 0;
  const record = (run: SimulatedRun) => {
    clock += 1;
    activity.recordRun({
      runId: run.view.runId,
      status: run.view.status,
      createdAt: String(BigInt(fixture.project.updatedAt) + BigInt(clock * 1000)),
      summary: run.view.planSummary[0] ?? "Simulated plan",
    });
  };
  const fails = () => runtime.outcome("agent.start") === "failure";

  function advance(run: SimulatedRun, index: number): void {
    const stages = run.view.stages.map((stage) => ({ ...stage }));
    if (index >= stages.length) {
      const applied = timelines.applyPrepared();
      run.view = {
        ...run.view,
        status: "completed",
        appliedChanges: applied ? [...fixture.agentPlan.appliedChanges] : [],
      };
      record(run);
      return;
    }
    if (fails() && index === 1) {
      stages[0] = { ...stages[0]!, status: "completed" };
      stages[index] = { ...stages[index]!, status: "failed" };
      for (let rest = index + 1; rest < stages.length; rest += 1)
        stages[rest] = { ...stages[rest]!, status: "skipped" };
      run.view = {
        ...run.view,
        status: "failed",
        stages,
        stopReason: "Simulated planning failure. No changes were applied.",
      };
      record(run);
      return;
    }
    if (index > 0) stages[index - 1] = { ...stages[index - 1]!, status: "completed" };
    if (run.gate === index) {
      stages[index] = { ...stages[index]!, status: "needs-approval" };
      run.view = { ...run.view, status: "awaiting-approval", stages };
      run.stop = () => undefined;
      record(run);
      return;
    }
    stages[index] = { ...stages[index]!, status: "running" };
    run.view = { ...run.view, status: index < 2 ? "planning" : "applying", stages };
    record(run);
    run.stop = runtime.schedule(() => {
      if (index === stages.length - 1) {
        const done = run.view.stages.map((stage) => ({ ...stage, status: "completed" as const }));
        run.view = { ...run.view, stages: done };
      }
      advance(run, index + 1);
    });
  }

  const find = (projectId: string, runId: string) =>
    projectId === fixture.project.id ? runs.get(runId) : undefined;

  return {
    availability: {
      startFromPrompt: AVAILABLE,
      readRun: AVAILABLE,
      cancelRun: AVAILABLE,
      approveRun: AVAILABLE,
    },
    startFromPrompt: (projectId, request, options) =>
      demoStep(runtime, "agent.request", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        const prompt = request.prompt.trim();
        if (prompt.length === 0 || prompt.length > MAX_PROMPT)
          return {
            kind: "error",
            message: `Describe the edit in 1–${MAX_PROMPT} characters.`,
            retryable: false,
          };
        const current = timelines.current(request.timelineId);
        if (!current) return notFound("This sample timeline is not available.");
        if (current.stateSha256 !== request.stateSha256)
          return {
            kind: "conflict",
            message: "Simulated conflict: the sample timeline changed. Reload before asking again.",
          };
        const run: SimulatedRun = {
          view: {
            runId: runtime.nextId("run"),
            projectId,
            status: "queued",
            planSummary: [...fixture.agentPlan.planSummary],
            stages: copy(fixture.agentPlan.stages),
            appliedChanges: [],
            stopReason: null,
            provenance: fixture.provenance,
          },
          stop: () => undefined,
          gate:
            request.requireApproval && fixture.agentPlan.stages.length > FIRST_CHANGE_STAGE
              ? FIRST_CHANGE_STAGE
              : null,
        };
        runs.set(run.view.runId, run);
        record(run);
        run.stop = runtime.schedule(() => advance(run, 0));
        return success(copy(run.view));
      }),
    approveRun: (projectId, runId, options) =>
      demoStep(runtime, "agent.approve", options?.signal, () => {
        const run = find(projectId, runId);
        if (!run) return notFound("This sample run is not available.");
        if (run.view.status !== "awaiting-approval" || run.gate === null)
          return {
            kind: "conflict",
            message: "This sample plan is no longer waiting for approval.",
          };
        const index = run.gate;
        run.gate = null;
        const stages = run.view.stages.map((stage, position) =>
          position === index ? { ...stage, status: "running" as const } : { ...stage },
        );
        run.view = { ...run.view, status: "applying", stages };
        record(run);
        run.stop = runtime.schedule(() => {
          if (index === stages.length - 1) {
            const done = run.view.stages.map((stage) => ({
              ...stage,
              status: "completed" as const,
            }));
            run.view = { ...run.view, stages: done };
          }
          advance(run, index + 1);
        });
        return success(copy(run.view));
      }),
    readRun: (projectId, runId, options) =>
      demoStep(runtime, "agent.read", options?.signal, () => {
        const run = find(projectId, runId);
        const view =
          run?.view ?? (projectId === fixture.project.id ? archive.read(runId) : undefined);
        return view ? success(copy(view)) : notFound("This sample run is not available.");
      }),
    cancelRun: (projectId, runId, options) =>
      demoStep(runtime, "agent.cancel", options?.signal, () => {
        const run = find(projectId, runId);
        if (!run) return notFound("This sample run is not available.");
        if (!TERMINAL.has(run.view.status)) {
          run.stop();
          run.view = {
            ...run.view,
            status: "cancelled",
            stages: run.view.stages.map((stage) =>
              stage.status === "completed" ? stage : { ...stage, status: "skipped" as const },
            ),
            stopReason: "Cancelled. No further sample changes were applied.",
          };
          record(run);
        }
        return success(copy(run.view));
      }),
  };
}
