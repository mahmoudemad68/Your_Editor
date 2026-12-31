import type { MediaAssetId, ProjectId } from "@editagent/domain";
import type { Pool } from "pg";
import type { CreditedFootage } from "../application/media-library.js";

/** B-roll of the shared registry that a saved timeline of the Project names. The credit is the same
 * permission that a render needs, and the server owns the key. */
export class PostgresCreditedFootage implements CreditedFootage {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async storageKey(project: ProjectId, asset: MediaAssetId): Promise<string | null> {
    const { rows } = await this.pool.query<{ storage_key: string }>(
      `SELECT a.storage_key FROM project_asset_credits c
       JOIN assets a ON a.id = c.asset_id AND a.content_sha256 = c.content_sha256
       WHERE c.project_id = $1 AND c.asset_id = $2 AND a.category = 'broll'
         AND starts_with(a.storage_key, 'assets/sha256/' || a.content_sha256 || '.')`,
      [project, asset],
    );
    return rows[0]?.storage_key ?? null;
  }
}
