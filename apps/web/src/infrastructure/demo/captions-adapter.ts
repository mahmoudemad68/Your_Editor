import { AVAILABLE, notFound, success } from "../../contracts/capability-outcome";
import type { CaptionsPort } from "../../contracts/captions-port";
import type { DemoFixture } from "./fixtures";
import { copy, demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";
import type { DemoTimelineState } from "./timeline-state";

/**
 * Sample caption tracks and the planned correction layer (D5). Proposals are kept in memory
 * only and never rewrite the sample transcript.
 */
export function createDemoCaptionsAdapter(
  runtime: DemoRuntime,
  fixture: DemoFixture,
  timelines: DemoTimelineState,
): CaptionsPort {
  const proposals = new Map<string, unknown>();
  runtime.onDispose(() => proposals.clear());
  return {
    availability: { readTracks: AVAILABLE, proposeCorrection: AVAILABLE },
    readTracks: (projectId, timelineId, options) =>
      demoStep(runtime, "captions.read", options?.signal, () => {
        const current = projectId === fixture.project.id ? timelines.current(timelineId) : null;
        return current
          ? success(copy(current.timeline.captionsV1 ?? []))
          : notFound("This sample timeline is not available.");
      }),
    proposeCorrection: (projectId, timelineId, proposal, options) =>
      demoStep(runtime, "captions.correct", options?.signal, () => {
        if (projectId !== fixture.project.id || !timelines.current(timelineId))
          return notFound("This sample timeline is not available.");
        const proposalId = runtime.nextId("caption_proposal");
        proposals.set(proposalId, copy(proposal));
        return success({ proposalId });
      }),
  };
}
