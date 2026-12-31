import type { Pool } from "pg";
import { uuidV7, type RenderProfile, type SourceSnapshot } from "@editagent/domain";
import { PermanentJobError } from "@editagent/job-queue";
import type { IRenderAssetResolver, ResolvedAsset } from "../application/ports.js";
import { MAX_STAGED_BYTES } from "./verified-assets.js";
interface SourceRow {
  id: string;
  kind: string;
  duration: string;
  storage_key: string;
  mime_type: string;
  content_sha256: string;
  byte_size: string;
  validation_source_sha256: string;
  audio_present: boolean | null;
  source_type?: string;
  root_media_id?: string;
  parameter_signature?: string;
  producer?: string;
}
interface ProxyRow {
  media_asset_id: string;
  storage_key: string;
  parameter_signature: string;
  content_sha256: string;
  byte_size: string;
}
/** The files of the registry that a render reads, by type. The name of an object ends with it. */
const LIBRARY_FILES: Readonly<Record<string, string>> = {
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};
/** Authorization is the durable Job project subject, never a URL or payload routing hint. Music and
 * B-roll of the shared registry belong to no project: they need the recorded credit of this one
 * (US-414, US-413). */
export class PostgresRenderAssetResolver implements IRenderAssetResolver {
  constructor(private readonly pool: Pick<Pool, "query">) {}
  private async rows(project: string, ids: readonly string[]) {
    uuidV7(project);
    for (const id of ids) uuidV7(id);
    return (
      await this.pool.query<SourceRow>(
        `SELECT a.id::text,a.kind,a.duration::text,a.storage_key,a.mime_type,a.content_sha256,a.byte_size::text,a.validation_source_sha256,
      'original' AS source_type,a.id::text AS root_media_id,NULL::text AS parameter_signature,NULL::text AS producer,
      (a.audio_codec IS NOT NULL) AS audio_present
      FROM media_assets a JOIN projects p ON p.id=a.project_id
      WHERE a.project_id=$1 AND p.deleted_at IS NULL AND a.id=ANY($2::uuid[])
        AND a.upload_state='uploaded' AND a.inspection_status='completed' AND a.validation_status='validated'
      UNION ALL SELECT d.id::text,'video',d.metadata->>'durationUs',d.storage_key,d.mime_type,d.content_sha256,d.byte_size::text,d.content_sha256,
        'edited-video',d.media_asset_id::text,d.parameter_signature,d.metadata->>'producer',
        CASE WHEN jsonb_typeof(d.metadata->'audioPresent')='boolean' THEN (d.metadata->>'audioPresent')::boolean ELSE NULL END
      FROM derived_assets d JOIN projects p ON p.id=d.project_id
      WHERE d.project_id=$1 AND p.deleted_at IS NULL AND d.id=ANY($2::uuid[]) AND d.kind='edited-video'
      UNION ALL SELECT l.id::text,CASE l.category WHEN 'music' THEN 'audio' ELSE 'video' END,l.duration_us::text,l.storage_key,l.mime_type,l.content_sha256,l.byte_size::text,l.content_sha256,
        'library',l.id::text,NULL,NULL,(l.audio_codec IS NOT NULL)
      FROM assets l JOIN project_asset_credits c ON c.asset_id=l.id AND c.content_sha256=l.content_sha256 JOIN projects p ON p.id=c.project_id
      WHERE c.project_id=$1 AND p.deleted_at IS NULL AND l.id=ANY($2::uuid[]) AND l.category IN ('music','broll')`,
        [project, ids],
      )
    ).rows;
  }
  async sourceReferences(
    project: string,
    ids: readonly string[],
    signal: AbortSignal,
  ): Promise<(SourceSnapshot & { rootMediaId: string })[]> {
    signal.throwIfAborted();
    if (ids.length < 1 || ids.length > 8)
      throw new PermanentJobError("Invalid editing source set.");
    const rows = await this.rows(project, ids),
      byId = new Map(rows.map((r) => [r.id, r]));
    if (rows.length !== byId.size) throw new PermanentJobError("Ambiguous source identity.");
    const sources = ids.map((id) => {
      const r = byId.get(id);
      if (
        !r ||
        r.kind !== "video" ||
        // An edit makes media of the project. Footage of the registry stays where its credit is.
        r.source_type === "library" ||
        !r.duration ||
        !/^(0|[1-9][0-9]{0,9})$/.test(r.duration) ||
        BigInt(r.duration) <= 0n ||
        BigInt(r.duration) > 1800000000n ||
        !r.root_media_id
      )
        throw new PermanentJobError("Editing source is unavailable.");
      return { id, kind: "video" as const, durationUs: r.duration, rootMediaId: r.root_media_id };
    });
    await this.resolve(project, sources, signal);
    return sources;
  }
  async resolve(
    project: string,
    sources: readonly SourceSnapshot[],
    signal: AbortSignal,
    profile?: RenderProfile,
  ): Promise<ResolvedAsset[]> {
    uuidV7(project);
    if (sources.length > 128) throw new PermanentJobError("Too many render assets.");
    signal.throwIfAborted();
    const result = {
      rows: await this.rows(
        project,
        sources.map((s) => s.id),
      ),
    };
    signal.throwIfAborted();
    const rows = new Map(result.rows.map((r) => [r.id, r]));
    if (rows.size !== result.rows.length) throw new PermanentJobError("Ambiguous render source.");
    let total = 0;
    const originals = sources.map((source) => {
      const row = rows.get(source.id);
      const sha = row?.content_sha256 ?? "";
      const byteSize = Number(row?.byte_size);
      const edited = row?.source_type === "edited-video";
      const library = row?.source_type === "library";
      const expectedKey = edited
        ? `projects/${project}/derived/${row?.root_media_id}/edited-video/${row?.parameter_signature}/${sha}.mp4`
        : library
          ? `assets/sha256/${sha}.${LIBRARY_FILES[row?.mime_type ?? ""]}`
          : `projects/${project}/media/sha256/${sha}`;
      const extensions: Record<string, string> = {
        "video/mp4": "mp4",
        "video/quicktime": "mp4",
        "video/x-matroska": "mp4",
        "video/webm": "mp4",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "image/png": "png",
        "image/jpeg": "jpg",
        ...(library ? { "audio/mp4": "m4a" } : {}),
      };
      const extension = row && extensions[row.mime_type];
      total += byteSize;
      if (
        !row ||
        !extension ||
        row.kind !== source.kind ||
        row.duration !== source.durationUs ||
        !/^[a-f0-9]{64}$/.test(sha) ||
        row.validation_source_sha256 !== sha ||
        typeof row.audio_present !== "boolean" ||
        (edited &&
          (!row.root_media_id ||
            !/^[a-f0-9]{64}$/.test(row.parameter_signature ?? "") ||
            row.producer !== "ffmpeg-edit-v1")) ||
        row.storage_key !== expectedKey ||
        !Number.isSafeInteger(byteSize) ||
        byteSize < 1 ||
        total > MAX_STAGED_BYTES
      )
        throw new PermanentJobError("Render asset is unavailable or untrusted.");
      return {
        sourceId: source.id,
        kind: source.kind,
        durationUs: source.durationUs,
        sha256: sha,
        byteSize,
        name: `${sha}.${extension}`,
        objectKey: expectedKey,
        audioPresent: row.audio_present,
      };
    });
    return profile === "preview" ? this.withProxies(project, originals, total, signal) : originals;
  }
  /**
   * Adds the US-128 picture proxy made from exactly these source bytes. A source without one, an
   * edited derivative, or a proxy that no longer fits the staging budget keeps its original: the
   * preview is then slower, not wrong.
   */
  private async withProxies(
    project: string,
    originals: ResolvedAsset[],
    staged: number,
    signal: AbortSignal,
  ): Promise<ResolvedAsset[]> {
    const videos = originals.filter((a) => a.kind === "video");
    if (videos.length === 0) return originals;
    const { rows } = await this.pool.query<ProxyRow>(
      `SELECT DISTINCT ON (d.media_asset_id) d.media_asset_id::text,d.storage_key,
        d.parameter_signature,d.content_sha256,d.byte_size::text
      FROM derived_assets d
      JOIN unnest($2::uuid[],$3::text[]) AS source(id,sha256) ON source.id=d.media_asset_id
      WHERE d.project_id=$1 AND d.kind='proxy' AND d.mime_type='video/mp4'
        AND d.metadata->'parameters'->>'version'='us128-v1'
        AND d.metadata->'parameters'->>'sourceSha256'=source.sha256
      ORDER BY d.media_asset_id,d.parameter_signature`,
      [project, videos.map((a) => a.sourceId), videos.map((a) => a.sha256)],
    );
    signal.throwIfAborted();
    const proxies = new Map(rows.map((r) => [r.media_asset_id, r]));
    let total = staged;
    return originals.map((asset) => {
      const row = asset.kind === "video" ? proxies.get(asset.sourceId) : undefined;
      if (!row) return asset;
      const sha256 = row.content_sha256,
        byteSize = Number(row.byte_size);
      const objectKey = `projects/${project}/derived/${asset.sourceId}/proxy/${row.parameter_signature}/proxy.mp4`;
      if (
        !/^[a-f0-9]{64}$/.test(sha256) ||
        !/^[a-f0-9]{64}$/.test(row.parameter_signature) ||
        row.storage_key !== objectKey ||
        !Number.isSafeInteger(byteSize) ||
        byteSize < 1
      )
        throw new PermanentJobError("Render asset is unavailable or untrusted.");
      if (total + byteSize > MAX_STAGED_BYTES) return asset;
      total += byteSize;
      return { ...asset, proxy: { sha256, byteSize, name: `${sha256}.mp4`, objectKey } };
    });
  }
}
