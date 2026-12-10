import { AVAILABLE, notFound, success } from "../../contracts/capability-outcome";
import type { AnalysisPort } from "../../contracts/analysis-port";
import type { DemoFixture } from "./fixtures";
import { copy, demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";

/** Authored sample analysis. Never claims analyzer confidence or real ASR output. */
export function createDemoAnalysisAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
): AnalysisPort {
  const find = (projectId: string, mediaAssetId: string) =>
    projectId === fixture.project.id
      ? fixture.analysis.find((item) => item.mediaAssetId === mediaAssetId)
      : undefined;
  return {
    availability: { readOverview: AVAILABLE, requestRetry: AVAILABLE },
    readOverview: (projectId, mediaAssetId, options) =>
      demoStep(runtime, "analysis.read", options?.signal, () => {
        const item = find(projectId, mediaAssetId);
        return item ? success(copy(item)) : notFound("This sample media has no analysis.");
      }),
    requestRetry: (projectId, mediaAssetId, options) =>
      demoStep(runtime, "analysis.retry", options?.signal, () =>
        find(projectId, mediaAssetId)
          ? success({ accepted: true } as const)
          : notFound("This sample media has no analysis."),
      ),
  };
}
