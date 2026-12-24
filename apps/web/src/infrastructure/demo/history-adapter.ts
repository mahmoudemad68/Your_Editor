import { AVAILABLE, notFound, success, unavailable } from "../../contracts/capability-outcome";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { HistoryPort } from "../../contracts/history-port";
import type { EditorTimeline } from "../../editor-contract";
import type { DemoFixture } from "./fixtures";
import { demoStep } from "./outcomes";
import type { SampleRunArchive } from "./run-archive";
import type { DemoRuntime } from "./runtime";
import type { DemoActivity } from "./activity";
import type { DemoTimelineState } from "./timeline-state";

/**
 * Simulated project activity and archived samples, with undo/redo between the current and
 * previous sample timeline snapshots. Undoing an archived change updates only the archived run.
 */
export function createDemoHistoryAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  activity: DemoActivity,
  archive: SampleRunArchive,
  timelines: DemoTimelineState,
): HistoryPort {
  function move(
    direction: "undo" | "redo",
    projectId: string,
    timelineId: string,
    stateSha256: string,
  ): CapabilityOutcome<EditorTimeline> {
    const current = projectId === fixture.project.id ? timelines.current(timelineId) : null;
    if (!current) return notFound("This sample timeline is not available.");
    if (current.stateSha256 !== stateSha256)
      return {
        kind: "conflict",
        message: "Simulated conflict: the sample timeline changed. Reload to review it.",
      };
    const moved = direction === "undo" ? timelines.undo() : timelines.redo();
    if (!moved)
      return unavailable(
        "NO_PREPARED_RESULT",
        direction === "undo"
          ? "There is no sample change to undo."
          : "There is no undone sample change to redo.",
      );
    const next = timelines.current(timelineId);
    return next ? success(next) : notFound("This sample timeline is not available.");
  }
  return {
    availability: {
      listRuns: AVAILABLE,
      listRenders: AVAILABLE,
      undoTimeline: AVAILABLE,
      redoTimeline: AVAILABLE,
    },
    subscribeRuns: archive.subscribe,
    listRuns: (projectId, options) =>
      demoStep(runtime, "history.runs", options?.signal, async () => {
        if (projectId !== fixture.project.id) return notFound();
        const outcome = await archive.list(options?.signal);
        return outcome.kind === "success"
          ? success({ runs: [...activity.runs(), ...outcome.data], hasMore: false })
          : outcome;
      }),
    listPromptSummaries: (projectId, options) =>
      demoStep(runtime, "history.prompts", options?.signal, () =>
        projectId === fixture.project.id ? success(archive.prompts()) : notFound(),
      ),
    undoRunChange: (projectId, runId, changeId, options) =>
      demoStep(runtime, "history.undoChange", options?.signal, () =>
        projectId === fixture.project.id
          ? archive.undo(runId, changeId, options?.signal)
          : notFound(),
      ),
    revertRun: (projectId, runId, options) =>
      demoStep(runtime, "history.revert", options?.signal, () =>
        projectId === fixture.project.id
          ? archive.undo(runId, undefined, options?.signal)
          : notFound(),
      ),
    listRenders: (projectId, options) =>
      demoStep(runtime, "history.renders", options?.signal, () =>
        projectId === fixture.project.id ? success(activity.renders()) : notFound(),
      ),
    undoTimeline: (projectId, timelineId, stateSha256, options) =>
      demoStep(runtime, "history.undo", options?.signal, () =>
        move("undo", projectId, timelineId, stateSha256),
      ),
    redoTimeline: (projectId, timelineId, stateSha256, options) =>
      demoStep(runtime, "history.redo", options?.signal, () =>
        move("redo", projectId, timelineId, stateSha256),
      ),
  };
}
