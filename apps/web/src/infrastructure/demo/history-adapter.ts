import { AVAILABLE, notFound, success } from "../../contracts/capability-outcome";
import type { HistoryPort } from "../../contracts/history-port";
import type { DemoFixture } from "./fixtures";
import { demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";
import type { DemoActivity } from "./activity";

/** History of runs and renders started in this demo workspace (in memory). */
export function createDemoHistoryAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  activity: DemoActivity,
): HistoryPort {
  return {
    availability: { listRuns: AVAILABLE, listRenders: AVAILABLE },
    listRuns: (projectId, options) =>
      demoStep(runtime, "history.runs", options?.signal, () =>
        projectId === fixture.project.id ? success(activity.runs()) : notFound(),
      ),
    listRenders: (projectId, options) =>
      demoStep(runtime, "history.renders", options?.signal, () =>
        projectId === fixture.project.id ? success(activity.renders()) : notFound(),
      ),
  };
}
