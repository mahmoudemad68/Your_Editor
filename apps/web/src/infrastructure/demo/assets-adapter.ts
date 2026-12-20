import { AVAILABLE, notFound, success } from "../../contracts/capability-outcome";
import type { AssetsPort } from "../../contracts/assets-port";
import type { DemoFixture } from "./fixtures";
import { copy, demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";

/** Placeholder library entries. No asset files are included in the demo. */
export function createDemoAssetsAdapter(runtime: DemoRuntime, fixture: DemoFixture): AssetsPort {
  return {
    availability: { list: AVAILABLE },
    list: (projectId, kind, options) =>
      demoStep(runtime, "assets.list", options?.signal, () =>
        projectId === fixture.project.id
          ? success(fixture.assets.filter((asset) => asset.kind === kind).map(copy))
          : notFound(),
      ),
  };
}
