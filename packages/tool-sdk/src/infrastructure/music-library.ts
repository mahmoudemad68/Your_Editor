import type { AssetTrustLevel, MusicRequest, MusicTrack } from "@editagent/domain";
import type { Pool } from "pg";
import type { MusicLibrary } from "../audio-tools.js";
import { licenseAllowed, type LicenseRow } from "./asset-search.js";

/** No person looks at the track before it is in the video. An untrusted pack was reviewed by nobody,
 * so its license is only a claim. */
export const MUSIC_TRUST_LEVELS: readonly AssetTrustLevel[] = ["first_party", "curated"];

/** Reads the asset registry. It gives no name, tag or credit: those are texts of an asset pack. */
export class PostgresMusicLibrary implements MusicLibrary {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async tracks(request: MusicRequest, signal: AbortSignal): Promise<readonly MusicTrack[]> {
    signal.throwIfAborted();
    const { rows } = await this.pool.query<
      LicenseRow & { id: string; duration_us: string; bpm: number; moods: string[] }
    >(
      `SELECT id::text, duration_us::text, bpm, moods, license_kind, license_id, license_url, attribution
       FROM assets WHERE category = 'music' AND trust_level = ANY ($1::text[])
         AND moods && $2::text[] AND bpm BETWEEN $3 AND $4 ORDER BY id`,
      [MUSIC_TRUST_LEVELS, request.moods, request.minBpm, request.maxBpm],
    );
    signal.throwIfAborted();
    // A registered asset can predate a license rule of today.
    return rows.filter(licenseAllowed).map((row) => ({
      assetId: row.id,
      durationUs: BigInt(row.duration_us),
      bpm: row.bpm,
      moods: row.moods,
    }));
  }
}
