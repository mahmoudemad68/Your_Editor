import { jobId, type MediaAssetId, type ProjectId } from "@editagent/domain";
import {
  enqueueJob,
  IdempotencyConflictError,
  requestMediaRevalidation,
  type RunJobDeps,
} from "@editagent/job-queue";
import type { ValidationPolicy } from "@editagent/shared";
import type { Pool } from "pg";
import {
  DerivationRetryConflict,
  type DerivationJobSnapshot,
  type InspectionJobs,
  type InspectionJobSnapshot,
  type MediaJobSnapshot,
  type MediaJobType,
} from "../application/inspection-job.js";

export class PostgresInspectionJobs implements InspectionJobs {
  constructor(
    private readonly pool: Pool,
    private readonly deps: RunJobDeps,
    private readonly config: {
      queueName: string;
      policy: ValidationPolicy;
      newJobId: () => string;
    },
  ) {}
  latest(mediaId: MediaAssetId) {
    return this.latestOfType(mediaId, "media.inspect");
  }
  latestDerivation(mediaId: MediaAssetId) {
    return this.latestOfType(mediaId, "media.derive");
  }
  private async latestOfType<T extends MediaJobType>(
    mediaId: MediaAssetId,
    type: T,
  ): Promise<MediaJobSnapshot<T> | null> {
    const result = await this.pool.query<MediaJobSnapshot<T>>(
      `${SELECT} WHERE subject_kind = 'media-asset' AND subject_id = $1 AND job_type = $2
       AND NOT EXISTS (SELECT 1 FROM jobs successor
         WHERE successor.subject_kind = jobs.subject_kind AND successor.subject_id = jobs.subject_id
           AND successor.job_type = jobs.job_type
           AND right(successor.idempotency_key, 43) = '.after.' || jobs.id::text)
       ORDER BY ($2 = 'media.derive' AND status IN ('Queued', 'Running', 'Retrying')) DESC,
         created_at DESC, id DESC LIMIT 1`,
      [mediaId, type],
    );
    return result.rows[0] ?? null;
  }
  async retry(
    mediaId: MediaAssetId,
    predecessorId: string,
    correlationId: string,
  ): Promise<InspectionJobSnapshot> {
    const result = await requestMediaRevalidation(this.deps, {
      jobId: this.config.newJobId(),
      mediaAssetId: mediaId,
      previousJobId: predecessorId,
      correlationId,
      queueName: this.config.queueName,
      policy: this.config.policy,
    });
    const saved = await this.pool.query<InspectionJobSnapshot>(`${SELECT} WHERE id = $1`, [
      jobId(result.jobId),
    ]);
    if (!saved.rows[0]) throw new Error("The inspection retry was not persisted.");
    return saved.rows[0];
  }

  async retryDerivation(
    project: ProjectId,
    mediaId: MediaAssetId,
    predecessorId: string,
    correlationId: string,
  ): Promise<DerivationJobSnapshot> {
    const previous = await this.deps.jobs.findById(jobId(predecessorId));
    const version = previous?.payload["version"];
    if (
      previous?.jobType !== "media.derive" ||
      !["Failed", "Cancelled"].includes(previous.status) ||
      previous.subject.kind !== "media-asset" ||
      previous.subject.mediaAssetId !== mediaId ||
      previous.payload["projectId"] !== project ||
      previous.payload["mediaAssetId"] !== mediaId ||
      typeof version !== "string" ||
      previous.timeoutMs === null ||
      previous.maxAttempts === null
    )
      throw new DerivationRetryConflict();

    const input = {
      id: this.config.newJobId(),
      queueName: this.config.queueName,
      jobType: "media.derive",
      idempotencyKey: `media.derive.${project}.${mediaId}.${version}.after.${previous.id}`,
      subject: previous.subject,
      payload: { projectId: project, mediaAssetId: mediaId, version, correlationId },
      timeoutMs: previous.timeoutMs,
      maxAttempts: previous.maxAttempts,
      backoffBaseMs: 1000,
    };
    // Requests for one predecessor share one successor: a later caller adopts the correlation of
    // the first. If Redis misses the message, the worker's derivation recovery publishes the row.
    const result = await enqueueJob(this.deps, input).catch(async (error: unknown) => {
      if (!(error instanceof IdempotencyConflictError)) throw error;
      const winner = await this.deps.jobs.findByIdempotencyKey(input.idempotencyKey);
      if (!winner) throw error;
      return enqueueJob(this.deps, {
        ...input,
        payload: { ...input.payload, correlationId: winner.payload["correlationId"] },
      });
    });
    const saved = await this.pool.query<DerivationJobSnapshot>(`${SELECT} WHERE id = $1`, [
      jobId(result.jobId),
    ]);
    if (!saved.rows[0]) throw new Error("The derivation retry was not persisted.");
    return saved.rows[0];
  }
}
// Select only public fields; the raw failure_reason and payload are never loaded.
const SELECT = `SELECT id::text AS "jobId", job_type AS "jobType", status, attempt_count AS attempt,
 CASE WHEN status = 'Failed' THEN 'processing_failed' WHEN status = 'Cancelled' THEN 'cancelled' ELSE NULL END AS reason,
 created_at::text AS "createdAt", updated_at::text AS "updatedAt", event_sequence::float8 AS sequence FROM jobs`;
