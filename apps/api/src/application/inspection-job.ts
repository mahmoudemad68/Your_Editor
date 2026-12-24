import type {
  JobStatus,
  MediaAssetId,
  ProjectId,
  ProjectRepository,
  UserId,
} from "@editagent/domain";
import { GetMediaDetails } from "./media-details.js";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";

export type MediaJobType = "media.inspect" | "media.derive";
/** Safe PostgreSQL read model. No payload or internal failure text crosses this port. */
export interface MediaJobSnapshot<T extends MediaJobType> {
  readonly jobId: string;
  readonly jobType: T;
  readonly status: JobStatus;
  readonly attempt: number;
  readonly reason: "processing_failed" | "cancelled" | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sequence: number;
}
export type InspectionJobSnapshot = MediaJobSnapshot<"media.inspect">;
export type DerivationJobSnapshot = MediaJobSnapshot<"media.derive">;

export interface InspectionJobs {
  latest(mediaId: MediaAssetId): Promise<InspectionJobSnapshot | null>;
  /** An unfinished derivation comes before any finished one, so a retry never runs beside it. */
  latestDerivation(mediaId: MediaAssetId): Promise<DerivationJobSnapshot | null>;
  retry(
    mediaId: MediaAssetId,
    predecessorId: string,
    correlationId: string,
  ): Promise<InspectionJobSnapshot>;
  retryDerivation(
    projectId: ProjectId,
    mediaId: MediaAssetId,
    predecessorId: string,
    correlationId: string,
  ): Promise<DerivationJobSnapshot>;
}
export class DerivationRetryConflict extends Error {
  constructor() {
    super("Only a failed or cancelled preview preparation can be retried.");
  }
}
export class InspectionRetryConflict extends Error {
  constructor() {
    super("Only a failed or cancelled inspection can be retried.");
  }
}
export class MediaInspectionJobs {
  constructor(
    private readonly details: GetMediaDetails,
    private readonly projects: ProjectRepository,
    private readonly jobs: InspectionJobs,
  ) {}
  async read(actor: UserId, project: ProjectId, media: MediaAssetId) {
    await this.details.execute(actor, project, media);
    return this.jobs.latest(media);
  }
  async retry(actor: UserId, project: ProjectId, media: MediaAssetId, correlation: string) {
    // The established media read predicate provides non-disclosure before role checks.
    await this.details.execute(actor, project, media);
    const loaded = await this.projects.findById(project);
    if (!loaded || !loaded.project.isListed() || loaded.project.roleOf(actor) === null) {
      throw new ProjectNotFoundError();
    }
    if (!["owner", "editor"].includes(loaded.project.roleOf(actor)!))
      throw new ProjectForbiddenError("Only an Owner or Editor can retry an inspection.");
    const previous = await this.jobs.latest(media);
    if (!previous || !["Failed", "Cancelled"].includes(previous.status))
      throw new InspectionRetryConflict();
    return this.jobs.retry(media, previous.jobId, correlation);
  }
  async readDerivation(actor: UserId, project: ProjectId, media: MediaAssetId) {
    await this.details.execute(actor, project, media);
    return this.jobs.latestDerivation(media);
  }
  async retryDerivation(
    actor: UserId,
    project: ProjectId,
    media: MediaAssetId,
    correlation: string,
  ) {
    // The same non-disclosing read predicate as the inspection retry, before the role check.
    const source = await this.details.execute(actor, project, media);
    const loaded = await this.projects.findById(project);
    const role = loaded?.project.isListed() ? loaded.project.roleOf(actor) : null;
    if (role === null) throw new ProjectNotFoundError();
    if (role !== "owner")
      throw new ProjectForbiddenError("Only an Owner can retry the preview preparation.");
    const previous = await this.jobs.latestDerivation(media);
    if (
      source.validation.status !== "validated" ||
      !previous ||
      !["Failed", "Cancelled"].includes(previous.status)
    )
      throw new DerivationRetryConflict();
    return this.jobs.retryDerivation(project, media, previous.jobId, correlation);
  }
}
