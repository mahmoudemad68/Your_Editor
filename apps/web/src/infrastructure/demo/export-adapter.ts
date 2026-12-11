import {
  AVAILABLE,
  notFound,
  success,
  unavailableCapability,
  type CapabilityOutcome,
} from "../../contracts/capability-outcome";
import type {
  ExportResult,
  ExportsPort,
  RenderJobView,
  RenderRequest,
} from "../../contracts/exports-port";
import type { ApiResult } from "../../project-contract";
import type { DemoActivity } from "./activity";
import type { DemoFixture } from "./fixtures";
import type { DemoJobEvent } from "./media-adapter";
import { demoStep } from "./outcomes";
import type { DemoRuntime } from "./runtime";
import type { DemoTimelineState } from "./timeline-state";

const TERMINAL = new Set<RenderJobView["status"]>(["Completed", "Failed", "Cancelled"]);

interface SimulatedJob {
  view: RenderJobView;
  timelineId: string;
  requestId: string;
  stop: () => void;
}

/**
 * Deterministic render simulation: Queued → Running → Completed (or Failed when scripted).
 * It is never a real queue receipt. Cancellation stops the scheduled steps; a job that already
 * completed stays completed. Dispose stops every job.
 */
export class DemoExportSimulator {
  private readonly jobs = new Map<string, SimulatedJob>();
  private sequence = 0;

  constructor(
    private readonly runtime: DemoRuntime,
    private readonly fixture: DemoFixture,
    private readonly timelines: DemoTimelineState,
    private readonly activity: DemoActivity,
    private readonly publish: (event: DemoJobEvent) => void,
  ) {}

  private timestamp(): string {
    this.sequence += 1;
    return String(BigInt(this.fixture.project.updatedAt) + BigInt(this.sequence * 1000));
  }

  private update(job: SimulatedJob, status: RenderJobView["status"], attempt: number): void {
    job.view = { ...job.view, status, attempt, updatedAt: this.timestamp() };
    this.activity.recordRender({
      jobId: job.view.jobId,
      status,
      timelineId: job.timelineId,
      createdAt: job.view.updatedAt,
    });
    this.publish({
      schemaVersion: 1,
      kind: "state",
      jobType: "render.remotion",
      jobId: job.view.jobId,
      projectId: this.fixture.project.id,
      eventId: `${job.view.jobId}:${this.sequence}`,
      sequence: this.sequence,
      attempt,
      status,
      occurredAt: new Date(Number(job.view.updatedAt)).toISOString(),
    });
  }

  start(
    projectId: string,
    request: RenderRequest,
    signal?: AbortSignal,
  ): Promise<CapabilityOutcome<RenderJobView>> {
    return demoStep(this.runtime, "exports.start", signal, () => {
      if (projectId !== this.fixture.project.id) return notFound();
      const current = this.timelines.current(request.timelineId);
      if (!current) return notFound("This sample timeline is not available.");
      if (current.stateSha256 !== request.stateSha256)
        return {
          kind: "conflict",
          message: "Simulated conflict: the sample timeline changed. Reload before rendering.",
        };
      const existing = [...this.jobs.values()].find((job) => job.requestId === request.requestId);
      if (existing) return success({ ...existing.view });
      const fails = this.runtime.outcome("exports.render") === "failure";
      const job: SimulatedJob = {
        view: { jobId: this.runtime.nextId("job"), status: "Queued", attempt: 0, updatedAt: "" },
        timelineId: request.timelineId,
        requestId: request.requestId,
        stop: () => undefined,
      };
      this.jobs.set(job.view.jobId, job);
      this.update(job, "Queued", 0);
      const stopRunning = this.runtime.schedule(() => {
        this.update(job, "Running", 1);
        const stopFinal = this.runtime.schedule(
          () => this.update(job, fails ? "Failed" : "Completed", 1),
          // Leave time to inspect progress and confirm cancellation in the sample workspace.
          16,
        );
        job.stop = stopFinal;
      }, 2);
      job.stop = stopRunning;
      return success({ ...job.view });
    });
  }

  read(
    projectId: string,
    jobId: string,
    signal?: AbortSignal,
  ): Promise<CapabilityOutcome<RenderJobView>> {
    return demoStep(this.runtime, "exports.read", signal, () => {
      const job = projectId === this.fixture.project.id ? this.jobs.get(jobId) : undefined;
      return job ? success({ ...job.view }) : notFound("This sample render is not available.");
    });
  }

  cancel(
    projectId: string,
    jobId: string,
    signal?: AbortSignal,
  ): Promise<CapabilityOutcome<RenderJobView>> {
    return demoStep(this.runtime, "exports.cancel", signal, () => {
      const job = projectId === this.fixture.project.id ? this.jobs.get(jobId) : undefined;
      if (!job) return notFound("This sample render is not available.");
      if (!TERMINAL.has(job.view.status)) {
        job.stop();
        this.update(job, "Cancelled", job.view.attempt);
      }
      return success({ ...job.view });
    });
  }

  result(
    projectId: string,
    jobId: string,
    signal?: AbortSignal,
  ): Promise<CapabilityOutcome<ExportResult>> {
    return demoStep(this.runtime, "exports.result", signal, () => {
      const job = projectId === this.fixture.project.id ? this.jobs.get(jobId) : undefined;
      if (!job) return notFound("This sample render is not available.");
      if (job.view.status !== "Completed")
        return { kind: "conflict", message: "This sample render has not completed." };
      return success({
        kind: "demo-sample",
        label: "Sample output — not a render of your media",
        sampleUrl: null,
        provenance: this.fixture.provenance,
      });
    });
  }

  toApiResult<T>(outcome: CapabilityOutcome<T>): ApiResult<T> {
    switch (outcome.kind) {
      case "success":
        return { ok: true, data: outcome.data };
      case "cancelled":
        return { ok: false, status: 0, message: "The request was cancelled." };
      case "not-found":
        return { ok: false, status: 404, message: outcome.message };
      case "conflict":
        return { ok: false, status: 409, message: outcome.message };
      case "unauthenticated":
        return { ok: false, status: 401, message: outcome.message };
      case "forbidden":
        return { ok: false, status: 403, message: outcome.message };
      case "unavailable":
        return { ok: false, status: 501, message: outcome.message };
      case "error":
        return { ok: false, status: 500, message: outcome.message };
    }
  }
}

export function createDemoExportsAdapter(
  runtime: DemoRuntime,
  simulator: DemoExportSimulator,
): ExportsPort {
  return {
    availability: {
      startRender: AVAILABLE,
      validateOutput: unavailableCapability(
        "NO_PREPARED_RESULT",
        "The demo does not simulate output validation.",
      ),
    },
    startRender: (projectId, request, options) =>
      simulator.start(projectId, request, options?.signal),
    readRender: (projectId, jobId, options) => simulator.read(projectId, jobId, options?.signal),
    cancelRender: (projectId, jobId, options) =>
      simulator.cancel(projectId, jobId, options?.signal),
    readResult: (projectId, jobId, options) => simulator.result(projectId, jobId, options?.signal),
    validateOutput: (_projectId, _jobId, options) =>
      demoStep(runtime, "exports.validate", options?.signal, () => ({
        kind: "unavailable",
        reason: "NO_PREPARED_RESULT",
        message: "The demo does not simulate output validation.",
      })),
  };
}
