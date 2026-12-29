import { compositionTiming } from "../application/timeline-mapping.js";
import { createServiceLogger, recordRenderDuration } from "@editagent/shared";
import { isRenderOutputFailure, type JobEnvelope } from "@editagent/domain";
import {
  PermanentJobError,
  JobExecutionUnconfirmedError,
  type JobSupervisor,
  type IsolatedHandler,
} from "@editagent/job-queue";
import type { IRenderStrategy, RenderArtifact } from "../application/ports.js";
import { renderEngine } from "../application/strategy-selection.js";
import { parseRenderInput, progressPercentage } from "./contract.js";
/** The strategy label of the duration metric. An input that no strategy accepts has none. */
function engineOf(input: ReturnType<typeof parseRenderInput>): string {
  try {
    return renderEngine(input);
  } catch {
    return "none";
  }
}
export class RenderJobSupervisor implements JobSupervisor {
  constructor(
    private strategy: IRenderStrategy,
    private onProgress: (id: string, percentage: number, attempt: number) => Promise<void>,
    private shutdown?: AbortSignal,
    private readonly validated?: (
      envelope: JobEnvelope,
      input: ReturnType<typeof parseRenderInput>,
      artifact: RenderArtifact,
    ) => Promise<void>,
  ) {}
  async run(envelope: JobEnvelope, _handler: IsolatedHandler, signal: AbortSignal): Promise<void> {
    if (envelope.jobType !== "render.remotion" || envelope.subject.kind !== "project")
      throw new PermanentJobError("Invalid render job subject.");
    const input = parseRenderInput(envelope.payload);
    const logger = createServiceLogger("render-worker"),
      started = Date.now();
    const context = {
      jobId: envelope.jobId,
      jobType: envelope.jobType,
      subjectId: envelope.subject.id,
      correlationId: input.correlationId,
      renderVersion: input.renderVersion,
      compositionId: input.compositionId,
      attempt: envelope.attempt,
      totalFrames: compositionTiming(input).durationInFrames,
      profile: input.compositionId === "TimelineV1" ? (input.profile ?? null) : null,
    };
    logger.info({ ...context, phase: "rendering" }, "render.started");
    const abort = new AbortController();
    const stop = () => abort.abort(signal.reason ?? new Error("Render service shutdown."));
    signal.addEventListener("abort", stop, { once: true });
    this.shutdown?.addEventListener("abort", stop, { once: true });
    if (signal.aborted || this.shutdown?.aborted) stop();
    let value = 0;
    let chain = Promise.resolve();
    let artifact: RenderArtifact | undefined;
    const measure = (outcome: "completed" | "cancelled" | "failed") =>
      recordRenderDuration(engineOf(input), outcome, (Date.now() - started) / 1000);
    try {
      await this.onProgress(envelope.jobId, 0, envelope.attempt);
      artifact = await this.strategy.render(
        input,
        envelope.subject.id,
        envelope.jobId,
        abort.signal,
        (p) => {
          const next = progressPercentage(p, value);
          if (next === value) return;
          value = next;
          chain = chain
            .then(() => this.onProgress(envelope.jobId, next, envelope.attempt))
            .catch(() => undefined);
        },
      );
      await chain;
      abort.signal.throwIfAborted();
      await this.validated?.(envelope, input, artifact);
      abort.signal.throwIfAborted();
      await this.onProgress(envelope.jobId, 100, envelope.attempt);
      abort.signal.throwIfAborted();
      measure("completed");
      logger.info(
        {
          ...context,
          phase: "validated_uploaded",
          wallTimeMs: Date.now() - started,
          outputKey: artifact.objectKey,
          outputSha256: artifact.sha256,
          ...artifact.loudness,
        },
        "render.finished",
      );
    } catch (error) {
      measure(abort.signal.aborted ? "cancelled" : "failed");
      if (artifact && abort.signal.aborted) {
        try {
          await this.strategy.discard(artifact);
        } catch {
          throw new JobExecutionUnconfirmedError();
        }
      }
      logger.error(
        {
          ...context,
          phase: "failed",
          errorCode: abort.signal.aborted
            ? "render_aborted"
            : error instanceof PermanentJobError && isRenderOutputFailure(error.message)
              ? error.message
              : "render_failed",
        },
        "render.failed",
      );
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
      this.shutdown?.removeEventListener("abort", stop);
    }
  }
}
