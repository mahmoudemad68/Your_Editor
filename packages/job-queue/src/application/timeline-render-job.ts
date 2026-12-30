import {
  editorPresentation,
  type LoudnessTarget,
  type RenderProfile,
  type Timeline,
} from "@editagent/domain";
import type { JobRequest } from "./run-job.js";

/** A captioned 45-second 1080p final measured 327 s; see docs/contracts/rendering-validation.md. */
const TIMEOUT_MS: Readonly<Record<RenderProfile, number>> = { preview: 300_000, final: 600_000 };
/** The ledger does not hold it, so whoever publishes a stored render job passes it again. */
export const TIMELINE_RENDER_BACKOFF_MS = 1000;

/** The one render job of a timeline, for a creator (the API) and for an agent run (the agent worker).
 * The key names the project, the actor and the request, so the same request never renders twice. The
 * caller has checked that the actor may edit the project and that the timeline is its current one. */
export function timelineRenderJob(input: {
  readonly id: string;
  readonly actor: string;
  readonly timeline: Timeline;
  /** `req_` and 32 hexadecimal digits. */
  readonly requestId: string;
  readonly profile: RenderProfile;
  readonly renderVersion: string;
  readonly loudness?: LoudnessTarget;
}): JobRequest {
  const { timeline, requestId, profile, loudness, renderVersion } = input;
  return {
    id: input.id,
    queueName: "render-remotion-v1",
    jobType: "render.remotion",
    idempotencyKey: `render:${timeline.projectId}:${input.actor}:${requestId}`,
    payload: {
      schemaVersion: 1,
      compositionId: "TimelineV1",
      profile,
      ...(loudness ? { loudness } : {}),
      renderVersion,
      correlationId: requestId,
      props: { timeline: timeline.toSnapshot(), ...editorPresentation() },
    },
    subject: { kind: "project", projectId: timeline.projectId },
    timeoutMs: TIMEOUT_MS[profile],
    maxAttempts: 3,
    backoffBaseMs: TIMELINE_RENDER_BACKOFF_MS,
  };
}
