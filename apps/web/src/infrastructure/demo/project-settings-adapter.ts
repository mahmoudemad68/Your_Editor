import {
  AVAILABLE,
  isMicrosecondString,
  notFound,
  success,
} from "../../contracts/capability-outcome";
import type {
  ProjectSettingsPort,
  ProjectSettingsView,
} from "../../contracts/project-settings-port";
import type { DemoFixture } from "./fixtures";
import { copy, demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";

/** Sample project settings, held in memory for the lifetime of the demo workspace. */
export function createDemoProjectSettingsAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
): ProjectSettingsPort {
  let settings: ProjectSettingsView = copy(fixture.settings);
  return {
    availability: { read: AVAILABLE, update: AVAILABLE },
    read: (projectId, options) =>
      demoStep(runtime, "settings.read", options?.signal, () =>
        projectId === fixture.project.id ? success(copy(settings)) : notFound(),
      ),
    update: (projectId, update, options) =>
      demoStep(runtime, "settings.update", options?.signal, () => {
        if (projectId !== fixture.project.id) return notFound();
        if (
          update.targetDurationUs !== undefined &&
          update.targetDurationUs !== null &&
          !isMicrosecondString(update.targetDurationUs)
        )
          return {
            kind: "error",
            message: "Duration must be a whole number of microseconds.",
            retryable: false,
          };
        settings = { ...settings, ...update };
        return success(copy(settings));
      }),
  };
}
