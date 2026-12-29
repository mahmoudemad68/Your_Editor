import { type AssetId } from "@editagent/domain";
import { type Pool } from "pg";
import { type AssetFrames } from "../application/import-asset-pack.js";

/** The picture of each b-roll asset (US-412). The AI worker reads it to compute the vector. */
export class PostgresAssetFrames implements AssetFrames {
  constructor(private readonly pool: Pick<Pool, "query">) {}

  async has(id: AssetId): Promise<boolean> {
    const found = await this.pool.query("SELECT 1 FROM asset_frames WHERE asset_id = $1", [id]);
    return found.rowCount === 1;
  }

  /** Two imports of the same file take the same frame, so the first one stays. */
  async save(id: AssetId, pixels: Uint8Array): Promise<void> {
    await this.pool.query(
      "INSERT INTO asset_frames (asset_id, pixels) VALUES ($1, $2) ON CONFLICT (asset_id) DO NOTHING",
      [id, Buffer.from(pixels)],
    );
  }
}
