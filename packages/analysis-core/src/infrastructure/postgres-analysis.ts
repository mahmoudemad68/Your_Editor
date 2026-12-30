import { randomBytes } from "node:crypto";
import { createUuidV7, Job, jobId, mediaAssetId, instant, type JobQueue } from "@editagent/domain";
import { PostgresJobRepository, enqueueJob, inStoredTrace } from "@editagent/job-queue";
import {
  analysisEvidence,
  parseMediaAnalysis,
  migrateMediaAnalysisToV1_3,
  validateMediaAnalysisV1_3,
  type MediaAnalysisV1_3,
} from "@editagent/schemas";
import {
  acceptTraceParent,
  currentTraceContext,
  recordJobTransition,
  withTraceContext,
} from "@editagent/shared";
import { type Pool, type PoolClient } from "pg";
import {
  ANALYSIS_QUEUE,
  ANALYSIS_VERSION,
  withSection,
  type Analyzer,
  type AnalysisDocument,
  type AnalysisReader,
  type AnalysisSection,
} from "../contracts.js";

import { type AnalysisConfiguration } from "../configuration.js";
import { configurationHash } from "../canonical.js";
import {
  analyzerIdentity,
  inputVariant,
  receiptMatches,
  type AcousticRuntime,
  type AnalyzerInput,
} from "../identity.js";
import {
  AnalysisAdmissionError,
  failureDetail,
  legacyAnalysisFailure,
  type AnalysisFailureCategory,
} from "../failures.js";

type Task = {
  job_id: string;
  media_asset_id: string;
  project_id: string;
  analyzer: Analyzer;
  generation: string;
  source_sha256: string;
  input_artifact_id: string;
  configuration_sha256: string;
  configuration: AnalysisConfiguration;
  result: unknown;
  failure: unknown;
  failure_category?: AnalysisFailureCategory | null;
  status: string;
  failure_reason?: string;
  applied: boolean;
  input_sha256: string;
  storage_key: string;
  duration: string;
  document: MediaAnalysisV1_3;
};

function currentVersion(document: unknown): MediaAnalysisV1_3 {
  const parsed = parseMediaAnalysis(document);
  return migrateMediaAnalysisToV1_3(parsed);
}
/**
 * The stored document that a new section goes into. Faces are the same in every version, so they
 * leave an older document in its version: a migration would change the pin of its other sections.
 */
const writable = (document: unknown, analyzers: readonly Analyzer[]): AnalysisDocument =>
  analyzers.every((analyzer) => analyzer === "faces")
    ? parseMediaAnalysis(document)
    : currentVersion(document);
/** The value of `document_sha256`: the pin of the sections that captions and silence edits use. */
const evidenceHash = (document: unknown) => configurationHash(analysisEvidence(document));
/** The values of `document` and `document_sha256`. The hash is taken from the JSON that is stored. */
function hashed(document: AnalysisDocument): [string, string] {
  const json = JSON.stringify(document);
  return [json, evidenceHash(JSON.parse(json))];
}
/** Replaces the document, under the row lock of the caller. */
async function replaceDocument(c: PoolClient, id: string, document: AnalysisDocument) {
  const [json, hash] = hashed(document);
  await c.query(
    "UPDATE media_analyses SET document=$2,document_sha256=$3,revision=revision+1 WHERE media_asset_id=$1",
    [id, json, hash],
  );
  // The trigger takes an unchanged hash beside a changed document for a writer that gave none, and
  // clears it. New faces do leave the hash as it is, so it is recorded again.
  await c.query(
    "UPDATE media_analyses SET document_sha256=$2 WHERE media_asset_id=$1 AND document_sha256 IS NULL",
    [id, hash],
  );
}
/** The trace of the upload that led to this asset's newest inspection or derivation. */
const traceOfAsset = (asset: string) =>
  `(SELECT t.trace_parent FROM jobs t WHERE t.subject_kind='media-asset' AND t.subject_id=${asset}
    AND t.job_type IN ('media.inspect','media.derive') AND t.trace_parent IS NOT NULL
    ORDER BY t.created_at DESC,t.id DESC LIMIT 1)`;
const newId = () => createUuidV7(Date.now(), randomBytes(10));
async function bounded<T>(operation: Promise<T>, milliseconds = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Analysis transport unavailable.")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
const ANALYZERS = ["transcript", "audio", "speech", "faces"] as const;
type AnalysisInput = AnalyzerInput & { artifactId: string };
type StoredTask = Task & { identity_sha256: string | null; inference_parameters: unknown };

/** Source/result authority is PostgreSQL; Redis publication is recoverable at-least-once. */
export class PostgresAnalysis implements AnalysisReader {
  constructor(private readonly pool: Pool) {}
  async admissionFailure(id: string): Promise<"authorization_revoked" | "publication_fenced"> {
    const row = await this.pool.query<{ revoked: boolean }>(
      `SELECT t.initiated_by IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM project_memberships pm WHERE pm.project_id=a.project_id AND pm.user_id=t.initiated_by
      AND pm.role IN ('owner','editor')) AS revoked FROM analysis_tasks t JOIN media_analyses a ON a.media_asset_id=t.media_asset_id WHERE t.job_id=$1`,
      [id],
    );
    return row.rows[0]?.revoked ? "authorization_revoked" : "publication_fenced";
  }

  async failureDetails(assetId: string, projectId: string, sourceSha256: string) {
    const result = await this.pool.query<{
      analyzer: Analyzer;
      failure_category: unknown;
      status: string;
      failure_reason: string | null;
      failure: { retryable?: boolean } | null;
    }>(
      `SELECT DISTINCT ON(t.analyzer) t.analyzer,t.failure_category,t.failure,j.status,j.failure_reason
       FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id JOIN media_analyses a ON a.media_asset_id=t.media_asset_id
       WHERE a.media_asset_id=$1 AND a.project_id=$2 AND a.source_sha256=$3
       ORDER BY t.analyzer,t.generation DESC`,
      [assetId, projectId, sourceSha256],
    );
    return {
      mediaAssetId: assetId,
      sourceSha256,
      failures: result.rows
        .filter((row) => row.status === "Failed" || row.status === "Cancelled")
        .map((row) => ({
          analyzer: row.analyzer,
          ...failureDetail(
            row.failure_category ??
              (row.failure_reason === "timed out"
                ? "timeout"
                : row.status === "Cancelled"
                  ? "cancelled"
                  : "internal"),
          ),
          retryable:
            row.failure_category === "analyzer_unavailable" && row.failure?.retryable === true,
        })),
    };
  }

  async scheduleDerivations(queue: JobQueue, queueName: string): Promise<void> {
    const jobs = new PostgresJobRepository(this.pool);
    const sources = await this.pool.query<{
      id: string;
      project_id: string;
      trace_parent: string | null;
    }>(`SELECT m.id,m.project_id,${traceOfAsset("m.id")} AS trace_parent FROM media_assets m JOIN projects p ON p.id=m.project_id
      WHERE m.validation_status='validated' AND p.deleted_at IS NULL AND m.kind='video' AND m.video_codec IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.idempotency_key='media.derive.'||m.project_id||'.'||m.id||'.us128-v1')
      ORDER BY m.id LIMIT 8`);
    for (const m of sources.rows) {
      const enqueue = () =>
        enqueueJob(
          {
            jobs,
            queue,
            now: () => instant(BigInt(Date.now())),
            newAttemptId: newId,
            supervisor: {
              async run() {
                throw new Error("Recovery does not execute jobs.");
              },
            },
          },
          {
            id: newId(),
            queueName,
            jobType: "media.derive",
            idempotencyKey: `media.derive.${m.project_id}.${m.id}.us128-v1`,
            subject: { kind: "media-asset", mediaAssetId: mediaAssetId(m.id) },
            payload: {
              version: "us128-v1",
              mediaAssetId: m.id,
              projectId: m.project_id,
              correlationId: "analysis-recovery",
            },
            timeoutMs: 1800000,
            maxAttempts: 3,
            backoffBaseMs: 1000,
          },
        );
      await bounded(withTraceContext(acceptTraceParent(m.trace_parent), enqueue));
    }
    const pending = await this.pool.query<{
      job_id: string;
    }>(`UPDATE analysis_derivation_publications SET lease_until_ms=
      (extract(epoch FROM clock_timestamp())*1000)::bigint+15000 WHERE job_id IN (
        SELECT o.job_id FROM analysis_derivation_publications o JOIN jobs j ON j.id=o.job_id WHERE j.status='Queued' AND lease_until_ms<
        (extract(epoch FROM clock_timestamp())*1000)::bigint ORDER BY o.job_id LIMIT 8 FOR UPDATE OF o SKIP LOCKED) RETURNING job_id`);
    for (const row of pending.rows) {
      const job = await jobs.findById(jobId(row.job_id));
      if (job?.status === "Queued")
        await bounded(
          inStoredTrace(jobs, job.id, () =>
            queue.enqueue({
              id: job.id,
              queueName: job.queueName!,
              jobType: job.jobType!,
              idempotencyKey: job.idempotencyKey!,
              payload: job.payload,
              subject: job.subject,
              timeoutMs: job.timeoutMs!,
              maxAttempts: job.maxAttempts!,
              backoffBaseMs: 1000,
            }),
          ),
        );
      await this.pool.query(
        "UPDATE analysis_derivation_publications SET published=true WHERE job_id=$1",
        [row.job_id],
      );
    }
  }

  async read(assetId: string, projectId: string, sourceSha256: string) {
    const r = await this.pool.query<{ document: unknown }>(
      "SELECT document FROM media_analyses WHERE media_asset_id=$1 AND project_id=$2 AND source_sha256=$3",
      [assetId, projectId, sourceSha256],
    );
    return r.rows[0] ? parseMediaAnalysis(r.rows[0].document) : null;
  }

  async discover(configuration: AnalysisConfiguration, limit = 8): Promise<number> {
    const sources = await this.pool.query<{ id: string }>(
      `SELECT m.id FROM media_assets m
      JOIN projects p ON p.id=m.project_id WHERE m.validation_status='validated' AND p.deleted_at IS NULL AND m.kind='video'
      AND (m.audio_codec IS NOT NULL OR m.video_codec IS NULL
        OR EXISTS(SELECT 1 FROM derived_assets d WHERE d.media_asset_id=m.id AND d.kind='proxy')
        OR EXISTS(SELECT 1 FROM jobs j WHERE j.idempotency_key='media.derive.'||m.project_id||'.'||m.id||'.us128-v1'
          AND j.status IN ('Failed','Cancelled')))
      AND (m.audio_codec IS NULL OR EXISTS(SELECT 1 FROM derived_assets d WHERE d.media_asset_id=m.id
        AND d.kind='extracted-audio' AND d.metadata->>'variant'='asr') AND EXISTS(SELECT 1 FROM derived_assets d WHERE d.media_asset_id=m.id
        AND d.kind='extracted-audio' AND d.metadata->>'variant'='mix'))
      AND NOT EXISTS(SELECT 1 FROM media_analyses a WHERE a.media_asset_id=m.id)
      ORDER BY m.id LIMIT $1`,
      [limit],
    );
    let count = 0;
    for (const { id } of sources.rows) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL lock_timeout='5s'");
        const r = await client.query<Record<string, unknown>>(
          `SELECT m.* FROM media_assets m
          JOIN projects p ON p.id=m.project_id WHERE m.id=$1 AND m.validation_status='validated'
          AND p.deleted_at IS NULL FOR UPDATE OF m`,
          [id],
        );
        const m = r.rows[0];
        if (!m) {
          await client.query("ROLLBACK");
          continue;
        }
        const absent = { status: "not_available" } as const;
        const data: Record<string, unknown> = { kind: m["kind"] };
        for (const [column, field] of [
          ["duration", "durationUs"],
          ["container", "container"],
          ["video_codec", "videoCodec"],
          ["audio_codec", "audioCodec"],
          ["width", "width"],
          ["height", "height"],
          ["display_width", "displayWidth"],
          ["display_height", "displayHeight"],
          ["rotation", "rotation"],
          ["frame_rate_mode", "frameRateMode"],
          ["color_space", "colorSpace"],
          ["sample_rate", "sampleRate"],
          ["audio_channels", "audioChannels"],
        ])
          if (m[column!] != null)
            data[field!] = field === "durationUs" ? String(m[column!]) : m[column!];
        if (m["frame_rate_numerator"] != null && m["frame_rate_denominator"] != null)
          data["frameRate"] = {
            numerator: String(m["frame_rate_numerator"]),
            denominator: String(m["frame_rate_denominator"]),
          };
        const unsupported = {
          status: "failed",
          failure: {
            code: "unsupported",
            reason: "This analysis is unsupported.",
            retryable: false,
          },
        };
        const document = validateMediaAnalysisV1_3({
          schemaVersion: "1.3.0",
          mediaAssetId: id,
          source: {
            sha256: m["content_sha256"],
            ...(m["duration"] == null ? {} : { durationUs: String(m["duration"]) }),
          },
          provenance: { producer: "media-analysis", producerVersion: ANALYSIS_VERSION },
          sections: {
            metadata: {
              status: "completed",
              data,
              provenance: {
                analyzer: "media-inspection",
                analyzerVersion: "us126-v1",
                sourceSha256: m["content_sha256"],
                configurationSha256: configurationHash({ version: "us126-v1" }),
              },
            },
            transcript: m["audio_codec"] == null ? unsupported : absent,
            audio: m["audio_codec"] == null ? unsupported : absent,
            scenes: absent,
            faces: absent,
            objects: absent,
          },
        });
        const inserted = await client.query(
          `INSERT INTO media_analyses(media_asset_id,project_id,source_sha256,document,document_sha256)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING media_asset_id`,
          [id, m["project_id"], m["content_sha256"], ...hashed(document)],
        );
        if (inserted.rowCount) {
          for (const [analyzer, input] of await this.analysisInputs(
            client,
            id,
            m["audio_codec"] != null,
          ))
            await this.insertTask(client, id, analyzer, 1, input, configuration);
          count++;
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
    return count;
  }

  /**
   * What each applicable analyzer reads: the newest verified derivative of its variant, bound to the
   * asset's own project and hash. Faces are left out while there is no proxy; that is not a failure
   * of the sound analysis.
   */
  private async analysisInputs(
    c: PoolClient,
    id: string,
    hasAudio: boolean,
  ): Promise<[Analyzer, AnalysisInput][]> {
    const { rows } = await c.query<AnalysisInput>(
      `SELECT DISTINCT ON (d.metadata->>'variant') d.id AS "artifactId",d.metadata->>'variant' AS variant,
      d.content_sha256 AS "inputSha256",a.project_id AS "projectId",a.source_sha256 AS "sourceSha256",
      m.duration::text AS "durationUs" FROM media_analyses a
      JOIN media_assets m ON m.id=a.media_asset_id AND m.project_id=a.project_id AND m.content_sha256=a.source_sha256
      JOIN derived_assets d ON d.media_asset_id=m.id AND d.project_id=a.project_id
      WHERE a.media_asset_id=$1 AND m.duration IS NOT NULL
      AND (d.kind,d.metadata->>'variant') IN (('extracted-audio','asr'),('extracted-audio','mix'),('proxy','proxy')) ORDER BY d.metadata->>'variant',d.created_at DESC,d.id`,
      [id],
    );
    return ANALYZERS.flatMap((analyzer): [Analyzer, AnalysisInput][] => {
      if (analyzer !== "faces" && !hasAudio) return [];
      const input = rows.find((row) => row.variant === inputVariant(analyzer));
      if (input) return [[analyzer, input]];
      if (analyzer === "faces") return [];
      throw new Error("Verified analysis audio is unavailable.");
    });
  }

  private async insertTask(
    c: PoolClient,
    id: string,
    analyzer: Analyzer,
    generation: number,
    input: AnalysisInput,
    configuration: AnalysisConfiguration,
    actorId?: string,
  ) {
    const hash = configurationHash(configuration);
    const job = Job.create(
      jobId(newId()),
      { kind: "media-asset", mediaAssetId: mediaAssetId(id) },
      instant(BigInt(Date.now())),
      {
        queueName: `${ANALYSIS_QUEUE}-${analyzer}`,
        jobType: `analysis.${analyzer}.v1`,
        idempotencyKey: `${ANALYSIS_VERSION}.${id}.${analyzer}.${hash}.${generation}`,
        timeoutMs:
          analyzer === "transcript"
            ? configuration.asr.timeout_ms
            : analyzer === "faces"
              ? configuration.faces.timeout_ms
              : 600000,
        maxAttempts: 2,
        payload: {
          schemaVersion: 1,
          analysisVersion: ANALYSIS_VERSION,
          analyzer,
          mediaAssetId: id,
          inputArtifactId: input.artifactId,
          configurationSha256: hash,
          generation,
        },
      },
    );
    await c.query(
      `INSERT INTO jobs(id,queue_name,job_type,idempotency_key,status,subject_kind,subject_id,payload,
      timeout_ms,max_attempts,attempt_count,created_at,updated_at,trace_parent)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,COALESCE($13::text,${generation === 1 ? traceOfAsset("$7") : "NULL"}))`,
      [
        job.id,
        job.queueName,
        job.jobType,
        job.idempotencyKey,
        job.status,
        "media-asset",
        id,
        job.payload,
        job.timeoutMs,
        job.maxAttempts,
        job.attemptCount,
        job.createdAt.toString(),
        currentTraceContext()?.traceparent ?? null,
      ],
    );
    await c.query(
      `INSERT INTO analysis_tasks(job_id,media_asset_id,analyzer,configuration_sha256,generation,input_artifact_id,configuration,deadline_at_ms,initiated_by,identity_sha256)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        job.id,
        id,
        analyzer,
        hash,
        generation,
        input.artifactId,
        configuration,
        (job.createdAt + BigInt(job.timeoutMs!)).toString(),
        actorId ?? null,
        analyzerIdentity(analyzer, configuration, input),
      ],
    );
  }

  async retry(
    id: string,
    projectId: string,
    analyzer: Analyzer,
    previousJobId: string,
    actorId?: string,
  ): Promise<string> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL lock_timeout='5s'");
      const locked = await c.query(
        "SELECT media_asset_id FROM media_analyses WHERE media_asset_id=$1 AND project_id=$2 FOR UPDATE",
        [id, projectId],
      );
      if (!locked.rowCount) throw new Error("Analysis is unavailable.");
      if (actorId) {
        const allowed = await c.query(
          `SELECT m.user_id FROM project_memberships m JOIN projects p ON p.id=m.project_id
          WHERE m.project_id=$1 AND m.user_id=$2 AND m.role IN ('owner','editor') AND p.deleted_at IS NULL FOR SHARE OF m,p`,
          [projectId, actorId],
        );
        if (!allowed.rowCount) throw new Error("Analysis retry permission denied.");
      }
      const r = await c.query<Task & { input_variant: string }>(
        `SELECT t.*,j.status,a.project_id,a.source_sha256,d.content_sha256 AS input_sha256,
        d.metadata->>'variant' AS input_variant,m.duration::text AS duration
        FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id JOIN media_analyses a ON a.media_asset_id=t.media_asset_id
        JOIN media_assets m ON m.id=a.media_asset_id JOIN derived_assets d ON d.id=t.input_artifact_id
        WHERE t.media_asset_id=$1 AND t.analyzer=$2 ORDER BY t.generation DESC LIMIT 1`,
        [id, analyzer],
      );
      const previous = r.rows[0];
      if (!previous) throw new Error("Analyzer is unavailable.");
      if (previous.job_id !== previousJobId) {
        const requested = await c.query<{ generation: string }>(
          "SELECT generation FROM analysis_tasks WHERE job_id=$1 AND media_asset_id=$2 AND analyzer=$3",
          [previousJobId, id, analyzer],
        );
        if (
          requested.rows[0] &&
          Number(previous.generation) === Number(requested.rows[0].generation) + 1
        ) {
          await c.query("COMMIT");
          return previous.job_id;
        }
        throw new Error("Stale analyzer predecessor.");
      }
      if (!["Completed", "Failed", "Cancelled"].includes(previous.status))
        throw new Error("Analyzer is still active.");
      await this.insertTask(
        c,
        id,
        analyzer,
        Number(previous.generation) + 1,
        {
          artifactId: previous.input_artifact_id,
          projectId: previous.project_id,
          sourceSha256: previous.source_sha256,
          durationUs: previous.duration,
          variant: previous.input_variant,
          inputSha256: previous.input_sha256,
        },
        previous.configuration,
        actorId,
      );
      const current = await c.query<{ document: MediaAnalysisV1_3 }>(
        "SELECT document FROM media_analyses WHERE media_asset_id=$1",
        [id],
      );
      const pending = withSection(writable(current.rows[0]!.document, [analyzer]), analyzer, {
        status: "not_available",
      });
      await replaceDocument(c, id, pending);
      const next = await c.query<{ job_id: string }>(
        "SELECT job_id FROM analysis_tasks WHERE media_asset_id=$1 AND analyzer=$2 ORDER BY generation DESC LIMIT 1",
        [id, analyzer],
      );
      await c.query("COMMIT");
      return next.rows[0]!.job_id;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }

  /** Records who asked; an asset without a document is still handled by `discover`. */
  async requestReanalysis(assetId: string, projectId: string, actorId: string): Promise<void> {
    await this.pool.query(
      `UPDATE media_analyses a SET reanalysis_requested_by=$3 WHERE a.media_asset_id=$1 AND a.project_id=$2
      AND EXISTS(SELECT 1 FROM project_memberships pm JOIN projects p ON p.id=pm.project_id
        WHERE pm.project_id=a.project_id AND pm.user_id=$3 AND pm.role IN ('owner','editor') AND p.deleted_at IS NULL)`,
      [assetId, projectId, actorId],
    );
  }

  /** Answers durable reanalysis requests. Returns the number of analyzer jobs it created. */
  async reconcile(
    configuration: AnalysisConfiguration,
    acoustic: AcousticRuntime,
    limit = 8,
  ): Promise<number> {
    const requested = await this.pool.query<{ media_asset_id: string }>(
      `SELECT a.media_asset_id FROM media_analyses a JOIN projects p ON p.id=a.project_id
      JOIN media_assets m ON m.id=a.media_asset_id AND m.project_id=a.project_id
      WHERE a.reanalysis_requested_by IS NOT NULL AND p.deleted_at IS NULL
      AND m.validation_status='validated' AND m.content_sha256=a.source_sha256 ORDER BY a.media_asset_id LIMIT $1`,
      [limit],
    );
    let scheduled = 0;
    for (const { media_asset_id: id } of requested.rows) {
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL lock_timeout='5s'");
        const created = await this.reconcileAsset(c, id, configuration, acoustic);
        await c.query("COMMIT");
        scheduled += created;
      } catch {
        // The request stays recorded. One unusable asset must not hold up the others.
        await c.query("ROLLBACK").catch(() => undefined);
      } finally {
        c.release();
      }
    }
    return scheduled;
  }

  private async reconcileAsset(
    c: PoolClient,
    id: string,
    configuration: AnalysisConfiguration,
    acoustic: AcousticRuntime,
  ): Promise<number> {
    // The same row lock as retry and applyTerminal: concurrent requests are answered in turn.
    const locked = await c.query<{
      project_id: string;
      actor: string | null;
      document: unknown;
      has_audio: boolean;
    }>(
      `SELECT a.project_id,a.reanalysis_requested_by AS actor,a.document,m.audio_codec IS NOT NULL AS has_audio
      FROM media_analyses a JOIN media_assets m ON m.id=a.media_asset_id AND m.project_id=a.project_id
      WHERE a.media_asset_id=$1 AND m.validation_status='validated' AND m.content_sha256=a.source_sha256
      FOR UPDATE OF a`,
      [id],
    );
    const analysis = locked.rows[0];
    if (!analysis?.actor) return 0;
    const allowed = await c.query(
      `SELECT m.user_id FROM project_memberships m JOIN projects p ON p.id=m.project_id
      WHERE m.project_id=$1 AND m.user_id=$2 AND m.role IN ('owner','editor') AND p.deleted_at IS NULL FOR SHARE OF m,p`,
      [analysis.project_id, analysis.actor],
    );
    const stale: Analyzer[] = [];
    if (allowed.rowCount) {
      const inputs = await this.analysisInputs(c, id, analysis.has_audio);
      const latest = await c.query<StoredTask>(
        `SELECT DISTINCT ON(t.analyzer) t.*,j.status
        FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id WHERE t.media_asset_id=$1
        ORDER BY t.analyzer,t.generation DESC`,
        [id],
      );
      for (const [analyzer, input] of inputs) {
        const task = latest.rows.find((row) => row.analyzer === analyzer);
        const identity = analyzerIdentity(analyzer, configuration, input);
        if (task && this.isCurrent(task, identity, configuration, acoustic, input)) continue;
        await this.insertTask(
          c,
          id,
          analyzer,
          Number(task?.generation ?? 0) + 1,
          input,
          configuration,
          analysis.actor,
        );
        stale.push(analyzer);
      }
    }
    await c.query(
      "UPDATE media_analyses SET reanalysis_requested_by=NULL WHERE media_asset_id=$1",
      [id],
    );
    // Full hit: the document, its revision and every receipt stay as they are.
    if (stale.length === 0) return 0;
    let pending = writable(analysis.document, stale);
    for (const analyzer of stale)
      pending = withSection(pending, analyzer, { status: "not_available" });
    await replaceDocument(c, id, pending);
    return stale.length;
  }

  /**
   * Records the hash of documents stored without one: rows from before migration 0033 and writes of
   * a worker of an earlier release. Readers compute it on each request until then.
   */
  async recordMissingHashes(limit = 8): Promise<number> {
    const missing = await this.pool.query<{ media_asset_id: string }>(
      "SELECT media_asset_id FROM media_analyses WHERE document_sha256 IS NULL ORDER BY media_asset_id LIMIT $1",
      [limit],
    );
    let recorded = 0;
    for (const { media_asset_id: id } of missing.rows) {
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        // The lock keeps the hash and its document together. A row in use is left for the next call.
        const { rows } = await c.query<{ document: unknown }>(
          `SELECT document FROM media_analyses WHERE media_asset_id=$1 AND document_sha256 IS NULL
          FOR UPDATE SKIP LOCKED`,
          [id],
        );
        if (rows[0])
          await c.query("UPDATE media_analyses SET document_sha256=$2 WHERE media_asset_id=$1", [
            id,
            evidenceHash(rows[0].document),
          ]);
        await c.query("COMMIT");
        recorded += rows.length;
      } catch {
        // Readers still compute this hash. One unusable document must not hold up the worker.
        await c.query("ROLLBACK").catch(() => undefined);
      } finally {
        c.release();
      }
    }
    return recorded;
  }

  private isCurrent(
    task: StoredTask,
    identity: string | null,
    configuration: AnalysisConfiguration,
    acoustic: AcousticRuntime,
    input: AnalysisInput,
  ): boolean {
    const same = identity !== null && task.identity_sha256 === identity;
    if (["Queued", "Retrying", "Running"].includes(task.status))
      // Work in flight under these exact settings and input answers this request too,
      // even when its identity can only be known by the worker.
      return (
        same ||
        (identity === null &&
          task.identity_sha256 === null &&
          task.configuration_sha256 === configurationHash(configuration) &&
          task.input_artifact_id === input.artifactId)
      );
    if (!same) return false;
    // A failure of the current identity is current: rerunning it is an explicit retry.
    if (task.status !== "Completed") return true;
    return receiptMatches(task.analyzer, configuration, input, acoustic, {
      result: task.result,
      inferenceParameters: task.inference_parameters,
    });
  }

  async input(id: string): Promise<Task | null> {
    const r = await this.pool.query<Task>(
      `SELECT t.*,j.status,a.project_id,a.source_sha256,a.document,
      d.content_sha256 AS input_sha256,d.storage_key,m.duration::text AS duration
      FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id JOIN media_analyses a ON a.media_asset_id=t.media_asset_id
      JOIN derived_assets d ON d.id=t.input_artifact_id JOIN media_assets m ON m.id=a.media_asset_id
      JOIN projects p ON p.id=a.project_id WHERE t.job_id=$1 AND p.deleted_at IS NULL AND
      m.content_sha256=a.source_sha256 AND m.validation_status='validated'
      AND d.media_asset_id=m.id AND d.project_id=a.project_id AND
      (t.initiated_by IS NULL OR EXISTS(SELECT 1 FROM project_memberships pm WHERE pm.project_id=a.project_id
        AND pm.user_id=t.initiated_by AND pm.role IN ('owner','editor'))) AND
      NOT EXISTS(SELECT 1 FROM analysis_tasks n WHERE n.media_asset_id=t.media_asset_id AND n.analyzer=t.analyzer AND n.generation>t.generation)`,
      [id],
    );
    return r.rows[0] ?? null;
  }

  async recordFailure(
    id: string,
    attempt: number,
    failure: Extract<AnalysisSection, { status: "failed" }>["failure"],
    category: AnalysisFailureCategory = "internal",
  ): Promise<void> {
    await this.pool.query(
      `UPDATE analysis_tasks SET failure=$3,failure_category=$4 WHERE job_id=$1 AND result IS NULL
      AND deadline_at_ms>(extract(epoch FROM clock_timestamp())*1000)::bigint AND EXISTS(SELECT 1 FROM jobs j
      WHERE j.id=job_id AND j.status='Running' AND j.attempt_count=$2)`,
      [id, attempt, failure, category],
    );
  }

  async clearAttemptFailure(id: string, attempt: number): Promise<void> {
    await this.pool.query(
      `UPDATE analysis_tasks SET failure=NULL,failure_category=NULL WHERE job_id=$1 AND result IS NULL
      AND EXISTS(SELECT 1 FROM jobs j WHERE j.id=job_id AND j.status='Running' AND j.attempt_count=$2)`,
      [id, attempt],
    );
  }

  async record(id: string, section: AnalysisSection, attempt: number): Promise<void> {
    const input = await this.input(id);
    if (!input) throw new AnalysisAdmissionError(await this.admissionFailure(id));
    const validated = withSection(currentVersion(input.document), input.analyzer, section).sections[
      input.analyzer === "speech" ? "audio" : input.analyzer
    ];
    const r = await this.pool.query(
      "UPDATE analysis_tasks SET result=$2,result_attempt=$3 WHERE job_id=$1 AND result IS NULL RETURNING job_id",
      [id, validated, attempt],
    );
    if (!r.rowCount && JSON.stringify(input.result) !== JSON.stringify(validated))
      throw new Error("Analysis result conflict.");
  }

  /**
   * One pass over expired, unpublished and finished tasks. The queue calls of each step run side by
   * side, so an unreachable queue costs one timeout for each step and not one for each task.
   */
  async recover(queue: JobQueue, limit = 8): Promise<void> {
    const jobs = new PostgresJobRepository(this.pool);
    const expired = await this.pool.query<{ job_id: string }>(
      `SELECT t.job_id FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id
      WHERE t.deadline_at_ms<=(extract(epoch FROM clock_timestamp())*1000)::bigint AND j.status IN ('Queued','Retrying','Running') LIMIT $1`,
      [limit],
    );
    await Promise.all(
      expired.rows.map(({ job_id: id }) =>
        bounded(queue.requestCancel(id), 1000).catch(() => undefined),
      ),
    );
    for (const { job_id: id } of expired.rows) {
      const job = await jobs.findById(jobId(id));
      if (job && ["Queued", "Retrying", "Running"].includes(job.status)) {
        const cancelled = job.cancel(
          instant(BigInt(Math.max(Date.now(), Number(job.updatedAt) + 1))),
        );
        const c = await this.pool.connect();
        try {
          await c.query("BEGIN");
          await c.query("SET LOCAL lock_timeout='5s'");
          const changed = await c.query(
            `UPDATE jobs SET status='Cancelled',failure_reason=NULL,updated_at=$2
              WHERE id=$1 AND status=$3 AND updated_at=$4 RETURNING id`,
            [id, cancelled.updatedAt.toString(), job.status, job.updatedAt.toString()],
          );
          if (changed.rowCount) {
            recordJobTransition(job.jobType ?? "unknown", "cancelled");
            await c.query(
              "UPDATE analysis_tasks SET failure=$2,failure_category='timeout' WHERE job_id=$1 AND result IS NULL",
              [id, { code: "timeout", reason: "Analysis timed out.", retryable: false }],
            );
            await c.query(
              `UPDATE job_attempts SET status='Cancelled',reason='cancelled',finished_at=$2
              WHERE job_id=$1 AND finished_at IS NULL`,
              [id, cancelled.updatedAt.toString()],
            );
          }
          await c.query("COMMIT");
        } catch (e) {
          await c.query("ROLLBACK");
          throw e;
        } finally {
          c.release();
        }
      }
    }
    const claimed = await this.pool.query<{ job_id: string }>(
      `UPDATE analysis_tasks SET publication_lease_until_ms=
      (extract(epoch FROM clock_timestamp())*1000)::bigint+15000 WHERE job_id IN
      (SELECT t.job_id FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id WHERE
        t.publication_lease_until_ms<(extract(epoch FROM clock_timestamp())*1000)::bigint AND j.status='Queued'
        ORDER BY t.job_id LIMIT $1 FOR UPDATE OF t SKIP LOCKED) RETURNING job_id`,
      [limit],
    );
    await Promise.all(
      claimed.rows.map(async ({ job_id: id }) => {
        const job = await jobs.findById(jobId(id));
        if (!job || job.status !== "Queued") return;
        try {
          await bounded(
            inStoredTrace(jobs, job.id, () =>
              queue.enqueue({
                id: job.id,
                queueName: job.queueName!,
                jobType: job.jobType!,
                idempotencyKey: job.idempotencyKey!,
                subject: job.subject,
                payload: job.payload,
                timeoutMs: job.timeoutMs!,
                maxAttempts: job.maxAttempts!,
                backoffBaseMs: 1000,
              }),
            ),
          );
        } catch {
          return;
        }
        await this.pool.query("UPDATE analysis_tasks SET published=true WHERE job_id=$1", [id]);
      }),
    );
    const terminal = await this.pool.query<{ job_id: string }>(
      `SELECT t.job_id FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id
      WHERE NOT t.applied AND j.status IN ('Completed','Failed','Cancelled') ORDER BY t.job_id LIMIT $1`,
      [limit],
    );
    const notices: Promise<void>[] = [];
    for (const { job_id: id } of terminal.rows) {
      await this.applyTerminal(id);
      notices.push(bounded(queue.publishState?.(id) ?? Promise.resolve()).catch(() => undefined));
    }
    await Promise.all(notices);
  }

  private async applyTerminal(id: string) {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL lock_timeout='5s'");
      const r = await c.query<Task>(
        `SELECT t.*,j.status,j.failure_reason,a.document FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id
        JOIN media_analyses a ON a.media_asset_id=t.media_asset_id WHERE t.job_id=$1 FOR UPDATE OF a,t`,
        [id],
      );
      const t = r.rows[0];
      if (!t || t.applied) {
        await c.query("COMMIT");
        return;
      }
      const newer = await c.query(
        "SELECT 1 FROM analysis_tasks WHERE media_asset_id=$1 AND analyzer=$2 AND generation>$3",
        [t.media_asset_id, t.analyzer, t.generation],
      );
      // A cancelled/expired attempt must not inherit an earlier retry's failure.
      const category =
        t.status === "Cancelled"
          ? t.failure_category === "timeout"
            ? "timeout"
            : "cancelled"
          : t.failure_reason === "timed out"
            ? "timeout"
            : (t.failure_category ?? "internal");
      if (t.status !== "Completed") {
        t.failure_category = category;
        const previousRetryable =
          typeof t.failure === "object" &&
          t.failure !== null &&
          "retryable" in t.failure &&
          t.failure.retryable === true;
        t.failure = legacyAnalysisFailure(
          category,
          category === "analyzer_unavailable" && previousRetryable && t.status !== "Cancelled",
        );
        await c.query("UPDATE analysis_tasks SET failure=$2,failure_category=$3 WHERE job_id=$1", [
          id,
          t.failure,
          category,
        ]);
      }
      if (!newer.rowCount) {
        let section =
          t.status === "Completed" && t.result != null
            ? t.result
            : {
                status: "failed",
                failure: t.failure ?? {
                  code: t.failure_reason === "timed out" ? "timeout" : "unavailable",
                  reason:
                    t.failure_reason === "timed out"
                      ? "Analysis timed out."
                      : "Analyzer is unavailable.",
                  retryable: t.status !== "Cancelled" && t.failure_reason !== "timed out",
                },
              };
        if (t.analyzer === "audio" || t.analyzer === "speech") {
          const audio = await c.query<{
            analyzer: Analyzer;
            status: string;
            result: AnalysisSection | null;
            failure: unknown;
          }>(
            `SELECT DISTINCT ON(t.analyzer) t.analyzer,j.status,t.result,t.failure
            FROM analysis_tasks t JOIN jobs j ON j.id=t.job_id WHERE t.media_asset_id=$1 AND t.analyzer IN ('audio','speech')
            ORDER BY t.analyzer,t.generation DESC`,
            [t.media_asset_id],
          );
          if (audio.rows.some((r) => !["Completed", "Failed", "Cancelled"].includes(r.status))) {
            await c.query("COMMIT");
            return;
          }
          if (
            audio.rows.every((r) => r.status === "Completed" && r.result?.status === "completed")
          ) {
            const acoustic = audio.rows.find((r) => r.analyzer === "audio")!.result!;
            const speech = audio.rows.find((r) => r.analyzer === "speech")!.result!;
            if (acoustic.status !== "completed" || speech.status !== "completed")
              throw new Error("Invalid audio receipt.");
            section = {
              status: "completed",
              data: { ...acoustic.data, ...speech.data },
              provenance: acoustic.provenance,
            };
          } else
            section = {
              status: "failed",
              failure: audio.rows.find((r) => r.status !== "Completed")?.failure ?? {
                code: "unavailable",
                reason: "Analyzer is unavailable.",
                retryable: true,
              },
            };
        }
        const document = withSection(
          writable(t.document, [t.analyzer]),
          t.analyzer,
          section as AnalysisSection,
        );
        await replaceDocument(c, t.media_asset_id, document);
      }
      await c.query("UPDATE analysis_tasks SET applied=true WHERE job_id=$1", [id]);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
}
