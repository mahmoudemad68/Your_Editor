import type { DemoMediaState } from "./media-state";
import { AVAILABLE, notFound, success } from "../../contracts/capability-outcome";
import type { AnalysisPort } from "../../contracts/analysis-port";
import type { DemoFixture } from "./fixtures";
import { copy, demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";

/** Authored sample analysis. Never claims analyzer confidence or real ASR output. */
export function createDemoAnalysisAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  media: DemoMediaState,
): AnalysisPort {
  const find = (projectId: string, mediaAssetId: string) =>
    media.find(projectId, mediaAssetId)
      ? fixture.analysis.find((item) => item.mediaAssetId === mediaAssetId)
      : undefined;
  return {
    availability: { readOverview: AVAILABLE, requestRetry: AVAILABLE },
    readOverview: (projectId, mediaAssetId, options) =>
      demoStep(runtime, "analysis.read", options?.signal, () => {
        const item = find(projectId, mediaAssetId);
        if (!item) return notFound("This sample media has no analysis.");
        const duration = media.find(projectId, mediaAssetId)?.details.duration;
        const samples = [0.18, 0.42, 0.24, 0.74, 0.91, 0.65, 0.22, 0.13, 0.51, 0.73, 0.44, 0.09];
        const waveformPeaks =
          duration && item.transcript.status === "completed"
            ? Array.from({ length: 180 }, (_, index) => {
                const amplitude = samples[index % samples.length]!;
                return {
                  atUs: String((BigInt(duration) * BigInt(index)) / 180n),
                  minimum: -amplitude,
                  maximum: amplitude,
                };
              })
            : [];
        return success(copy({ ...item, waveformPeaks }));
      }),
    requestRetry: (projectId, mediaAssetId, options) =>
      demoStep(runtime, "analysis.retry", options?.signal, () =>
        find(projectId, mediaAssetId)
          ? success({ accepted: true } as const)
          : notFound("This sample media has no analysis."),
      ),
  };
}
