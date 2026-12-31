import { randomBytes } from "node:crypto";
import {
  DomainError,
  REFUSED_LICENSE_NAMES,
  REFUSED_LICENSE_URLS,
  SPDX_LICENSE_IDS,
  assetLicense,
  createUuidV7,
  projectId,
  requiresAttribution,
  type AssetTrustLevel,
  type LicenseKind,
} from "@editagent/domain";
import type { Pool } from "pg";
import type {
  AssetSearch,
  AssetSearchCategory,
  AssetSearchHit,
  AssetSearchLicense,
  AssetSearchRequest,
  AssetSearchResult,
} from "../asset-search.js";
import type { ToolJobLifecycle } from "../remote.js";
import { ToolError } from "../validation.js";

/** The AI worker consumes this queue (composition/asset_search.py). */
export const ASSET_QUERY_QUEUE = "asset-embed-query-v1";
export const ASSET_QUERY_JOB_TYPE = "asset.embed-query.v1";
const POLL_MS = 40;

const NAME_PATTERNS = REFUSED_LICENSE_NAMES.flatMap(({ patterns }) =>
  patterns.map(({ source }) => source),
);
const URL_PATTERNS = REFUSED_LICENSE_URLS.map(({ source }) => source);

/** The rows a search may return. It stands in front of every ranking and every count, so a limit
 * never cuts away an asset that matches. A registered asset can predate a license rule, so the
 * rules of migration 0039 are applied here again. The domain has the last word on a license, for a
 * result and for the count alike: see licenseAllowed. Parameters $2 to $11. */
const MATCHES = `a.category = $2
  AND ($3::text IS NULL OR CASE $3::text
    WHEN 'landscape' THEN a.width > a.height
    WHEN 'portrait' THEN a.width < a.height
    WHEN 'square' THEN a.width = a.height
  END)
  AND ($4::bigint IS NULL OR a.duration_us >= $4)
  AND ($5::bigint IS NULL OR a.duration_us <= $5)
  AND ($6::text[] IS NULL
    OR CASE a.license_kind WHEN 'spdx' THEN a.license_id ELSE 'named' END = ANY ($6))
  AND CASE a.license_kind
    WHEN 'spdx' THEN a.license_id = ANY ($7::text[])
    WHEN 'named' THEN btrim(regexp_replace(lower(a.license_id COLLATE "C"), '[^a-z]+', ' ', 'g'))
      !~ ALL ($8::text[])
    ELSE false
  END
  AND (a.license_url IS NULL OR lower(a.license_url COLLATE "C") !~ ALL ($9::text[]))
  AND a.id <> ALL ($10::uuid[])
  AND ($11::text[] IS NULL OR a.trust_level = ANY ($11))`;

/** For an asset that no person looks at before it is in the video. An untrusted pack was reviewed by
 * nobody, so its license is only a claim. */
export const REVIEWED_TRUST_LEVELS: readonly AssetTrustLevel[] = ["first_party", "curated"];

export interface LicenseRow {
  license_kind: LicenseKind;
  license_id: string;
  license_url: string | null;
  attribution: string | null;
}
interface HitRow extends LicenseRow {
  id: string;
  category: AssetSearchCategory;
  score: number;
  duration_us: string | null;
  width: number | null;
  height: number | null;
  byte_size: string;
  bpm: number | null;
  trust_level: AssetTrustLevel;
}

/** Ranks the library inside PostgreSQL. The AI worker turns the text into vectors, so neither the
 * text nor an asset leaves this system. */
export class PostgresAssetSearch implements AssetSearch {
  constructor(
    private readonly pool: Pool,
    private readonly jobs: ToolJobLifecycle,
  ) {}

  async search(request: AssetSearchRequest, signal: AbortSignal): Promise<AssetSearchResult> {
    signal.throwIfAborted();
    const id = createUuidV7(Date.now(), randomBytes(10));
    await this.pool.query(
      `INSERT INTO asset_search_queries (id, project_id, text, pictures, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, request.projectId, request.text, request.category === "broll", Date.now()],
    );
    let embedded = false;
    try {
      await this.embed(id, request.projectId, signal);
      embedded = true;
      return await this.rank(id, request, signal);
    } finally {
      // The text of a person is not kept. If this fails, the AI worker deletes the row later.
      await this.pool
        .query("DELETE FROM asset_search_queries WHERE id = $1", [id])
        .catch(() => undefined);
      if (!embedded) await this.jobs.cancel(id).catch(() => undefined);
    }
  }

  /** The job carries no text: its payload stays in the job history. */
  private async embed(id: string, project: string, signal: AbortSignal): Promise<void> {
    await this.jobs.enqueue({
      id,
      queueName: ASSET_QUERY_QUEUE,
      jobType: ASSET_QUERY_JOB_TYPE,
      idempotencyKey: `asset-query:${id}`,
      payload: { schemaVersion: 1 },
      subject: { kind: "project", projectId: projectId(project) },
      timeoutMs: 15_000,
      maxAttempts: 2,
      backoffBaseMs: 100,
    });
    for (;;) {
      signal.throwIfAborted();
      const { rows } = await this.pool.query<{ embedded: boolean; status: string | null }>(
        `SELECT q.text IS NULL AS embedded, j.status
         FROM asset_search_queries q LEFT JOIN jobs j ON j.id = q.id WHERE q.id = $1`,
        [id],
      );
      if (rows[0]?.embedded) return;
      if (!rows[0] || rows[0].status === "Failed" || rows[0].status === "Cancelled")
        throw new ToolError("remote_failed");
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  private async rank(
    id: string,
    request: AssetSearchRequest,
    signal: AbortSignal,
  ): Promise<AssetSearchResult> {
    const refused: string[] = [];
    const values = () => [
      id,
      request.category,
      request.orientation ?? null,
      request.minDurationUs?.toString() ?? null,
      request.maxDurationUs?.toString() ?? null,
      request.licenses ?? null,
      SPDX_LICENSE_IDS,
      NAME_PATTERNS,
      URL_PATTERNS,
      refused,
      request.reviewedOnly ? REVIEWED_TRUST_LEVELS : null,
    ];
    for (;;) {
      signal.throwIfAborted();
      // The two scores are cosines of different models. Their plain sum is the ranking that
      // docs/contracts/asset-registry.md measures. An asset without a picture vector gets none.
      const { rows } = await this.pool.query<HitRow>(
        `SELECT a.id::text AS id, a.category, a.duration_us::text AS duration_us, a.width, a.height,
           a.byte_size::text AS byte_size, a.bpm, a.license_kind, a.license_id, a.license_url, a.attribution, a.trust_level,
           1 - (t.embedding <=> q.text_embedding)
             + COALESCE(1 - (p.embedding <=> q.image_embedding), 0) AS score
         FROM asset_search_queries q
         JOIN assets a ON ${MATCHES}
         JOIN asset_embeddings t ON t.asset_id = a.id AND t.kind = 'text'
           AND t.model = q.text_model AND t.revision = q.text_revision
         LEFT JOIN asset_embeddings p ON p.asset_id = a.id AND p.kind = 'image'
           AND p.model = q.image_model AND p.revision = q.image_revision
         WHERE q.id = $1
         ORDER BY score DESC, a.created_at, a.id
         LIMIT $12`,
        [...values(), request.limit],
      );
      const now = rows.filter((row) => !licenseAllowed(row)).map((row) => row.id);
      if (now.length > 0) {
        // The domain also reads an encoded URL. Without these rows the next ones move up.
        refused.push(...now);
        continue;
      }
      // One row for each license, so that the domain rule decides here as well.
      const missing = await this.pool.query<LicenseRow & { count: string }>(
        `SELECT a.license_kind, a.license_id, a.license_url, a.attribution, count(*)::text AS count
         FROM asset_search_queries q JOIN assets a ON ${MATCHES}
         WHERE q.id = $1 AND NOT EXISTS (
           SELECT 1 FROM asset_embeddings t WHERE t.asset_id = a.id AND t.kind = 'text'
             AND t.model = q.text_model AND t.revision = q.text_revision)
         GROUP BY a.license_kind, a.license_id, a.license_url, a.attribution`,
        values(),
      );
      const notIndexed = missing.rows
        .filter(licenseAllowed)
        .reduce((sum, { count }) => sum + Number(count), 0);
      return { hits: rows.map(hit), notIndexed };
    }
  }
}

const claim = (row: LicenseRow) => ({
  kind: row.license_kind,
  id: row.license_id,
  url: row.license_url,
  attribution: row.attribution,
});
/** The rule for new assets, which also reads an encoded URL. The SQL above cannot. */
export function licenseAllowed(row: LicenseRow): boolean {
  try {
    assetLicense(claim(row));
    return true;
  } catch (error) {
    if (error instanceof DomainError) return false;
    throw error;
  }
}
function hit(row: HitRow): AssetSearchHit {
  return {
    assetId: row.id,
    category: row.category,
    score: row.score,
    durationUs: row.duration_us === null ? null : BigInt(row.duration_us),
    width: row.width,
    height: row.height,
    byteSize: BigInt(row.byte_size),
    bpm: row.bpm,
    license: row.license_kind === "spdx" ? (row.license_id as AssetSearchLicense) : "named",
    attributionRequired: requiresAttribution(claim(row)),
    trustLevel: row.trust_level,
  };
}
