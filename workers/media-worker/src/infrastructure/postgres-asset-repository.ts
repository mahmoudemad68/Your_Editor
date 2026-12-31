import {
  Asset,
  AssetConflict,
  type AssetId,
  type AssetQuery,
  assetQueryLimit,
  type AssetRepository,
  type AssetSnapshot,
  instant,
  requiresAttribution,
  SPDX_LICENSE_IDS,
} from "@editagent/domain";
import { type Pool } from "pg";

interface AssetRow {
  id: string;
  category: AssetSnapshot["category"];
  name: string;
  description: string | null;
  tags: string[];
  bpm: number | null;
  moods: string[] | null;
  loop_start_us: string | null;
  loop_end_us: string | null;
  license_kind: AssetSnapshot["license"]["kind"];
  license_id: string;
  license_url: string | null;
  attribution: string | null;
  source_name: string;
  source_url: string | null;
  trust_level: AssetSnapshot["trustLevel"];
  content_sha256: string;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  duration_us: string | null;
  width: number | null;
  height: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  sample_rate: number | null;
  audio_channels: number | null;
  validator: string;
  created_at: string;
}

const NO_CREDIT = SPDX_LICENSE_IDS.filter((id) => !requiresAttribution({ kind: "spdx", id }));

export class PostgresAssetRepository implements AssetRepository {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async find(id: AssetId): Promise<Asset | null> {
    return (await this.select("WHERE id = $1", [id]))[0] ?? null;
  }

  async findByContent(contentSha256: string): Promise<Asset | null> {
    return (await this.select("WHERE content_sha256 = $1", [contentSha256]))[0] ?? null;
  }

  async search(query: AssetQuery): Promise<readonly Asset[]> {
    return this.select(
      `WHERE ($1::text IS NULL OR category = $1)
         AND tags @> $2::text[]
         AND ($3::text[] IS NULL OR (license_kind = 'spdx' AND license_id = ANY ($3)))
         AND ($4::text[] IS NULL OR (license_kind = 'spdx' AND license_id = ANY ($4)))
         AND ($5::text[] IS NULL OR trust_level = ANY ($5))
       ORDER BY created_at, id LIMIT $6`,
      [
        query.category ?? null,
        query.tags ?? [],
        query.licenseIds ?? null,
        query.attributionFree === true ? NO_CREDIT : null,
        query.trustLevels ?? null,
        assetQueryLimit(query),
      ],
    );
  }

  async save(asset: Asset): Promise<void> {
    const { license, source, music, technical, ...row } = asset.toSnapshot();
    const result = await this.pool.query(
      `INSERT INTO assets (id, category, name, description, tags, bpm, moods, license_kind,
         license_id, license_url, attribution, source_name, source_url, trust_level,
         content_sha256, storage_key, mime_type, byte_size, duration_us, width, height,
         video_codec, audio_codec, sample_rate, audio_channels, validator, created_at,
         loop_start_us, loop_end_us)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
         $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29)
       ON CONFLICT (content_sha256) DO NOTHING`,
      [
        row.id,
        row.category,
        row.name,
        row.description,
        row.tags,
        music?.bpm ?? null,
        music?.moods ?? null,
        license.kind,
        license.id,
        license.url,
        license.attribution,
        source.name,
        source.url,
        row.trustLevel,
        row.contentSha256,
        asset.storageKey,
        technical.mimeType,
        row.byteSize,
        technical.durationUs?.toString() ?? null,
        technical.width,
        technical.height,
        technical.videoCodec,
        technical.audioCodec,
        technical.sampleRate,
        technical.audioChannels,
        row.validator,
        row.createdAt.toString(),
        music?.loop?.startUs.toString() ?? null,
        music?.loop?.endUs.toString() ?? null,
      ],
    );
    if (result.rowCount !== 1) throw new AssetConflict();
  }

  private async select(where: string, values: readonly unknown[]): Promise<Asset[]> {
    const { rows } = await this.pool.query<AssetRow>(`SELECT * FROM assets ${where}`, [...values]);
    return rows.map(restore);
  }
}

/**
 * Checks the shape of the row again, so a damaged row is never served. The license rules are not
 * repeated: a row that an earlier list accepted stays readable when the list grows.
 */
function restore(row: AssetRow): Asset {
  const asset = Asset.restore({
    id: row.id,
    category: row.category,
    name: row.name,
    description: row.description,
    tags: row.tags,
    music:
      row.bpm === null || row.moods === null
        ? null
        : {
            bpm: row.bpm,
            moods: row.moods,
            ...(row.loop_start_us === null || row.loop_end_us === null
              ? {}
              : { loop: { startUs: BigInt(row.loop_start_us), endUs: BigInt(row.loop_end_us) } }),
          },
    license: {
      kind: row.license_kind,
      id: row.license_id,
      url: row.license_url,
      attribution: row.attribution,
    },
    source: { name: row.source_name, url: row.source_url },
    trustLevel: row.trust_level,
    contentSha256: row.content_sha256,
    byteSize: row.byte_size,
    technical: {
      mimeType: row.mime_type,
      durationUs: row.duration_us === null ? null : BigInt(row.duration_us),
      width: row.width,
      height: row.height,
      videoCodec: row.video_codec,
      audioCodec: row.audio_codec,
      sampleRate: row.sample_rate,
      audioChannels: row.audio_channels,
    },
    validator: row.validator,
    createdAt: instant(row.created_at),
  });
  if (asset.storageKey !== row.storage_key)
    throw new Error("A stored asset does not match its storage key.");
  return asset;
}
