import { DerivedAsset, type MediaAssetId } from "@editagent/domain";
import type { Pool } from "pg";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import type { DerivedAssetReader, OpenRequest } from "../application/media-library.js";
import { beginWithBudget } from "./database-pool.js";

interface Row {
  id: string;
  media_asset_id: string;
  project_id: string;
  kind: string;
  storage_key: string;
  parameter_signature: string;
  mime_type: string;
  byte_size: string;
  content_sha256: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

const LIST = `SELECT id::text, media_asset_id::text, project_id::text, kind, storage_key,
    parameter_signature, mime_type, byte_size::text, content_sha256, metadata,
    created_at::text, updated_at::text
  FROM derived_assets WHERE media_asset_id = $1 AND kind IN ('proxy', 'thumbnail', 'extracted-audio')
  ORDER BY created_at DESC, id DESC`;

/** Enough for every speech request that may be open, and fewer than the connections of the pool. */
export const MAX_OPEN_LOOKUPS = 8;

/** Independent API read adapter over the US-128 persisted records. */
export class PostgresDerivedAssetReader implements DerivedAssetReader {
  /** Lookups for a request that have not settled yet, also when the request has closed. */
  private open = 0;

  constructor(private readonly pool: Pool) {}

  async listByMediaAsset(
    id: MediaAssetId,
    request?: OpenRequest,
  ): Promise<readonly DerivedAsset[]> {
    const { rows } = request
      ? await this.readFor(request, id)
      : await this.pool.query<Row>(LIST, [id]);
    return rows.map((row) =>
      DerivedAsset.restore({
        id: row.id,
        mediaAssetId: row.media_asset_id,
        kind: row.kind,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        artifact: {
          projectId: row.project_id,
          storageKey: row.storage_key,
          parameterSignature: row.parameter_signature,
          mimeType: row.mime_type,
          byteSize: row.byte_size,
          sha256: row.content_sha256,
          metadata: row.metadata,
        },
      }),
    );
  }
  /**
   * The driver cannot cancel a statement, so a lookup goes on after its request has closed. It then
   * ends by itself, at the pool's limits for a connection and a statement or sooner, and until it
   * does it counts here. So a caller who comes and goes cannot take the pool from everybody else.
   */
  private async readFor(request: OpenRequest, id: MediaAssetId) {
    if (this.open >= MAX_OPEN_LOOKUPS)
      throw new DatabaseUnavailable(new Error("Too many lookups of derivatives are still open."));
    this.open += 1;
    try {
      const client = await this.pool.connect();
      let broken: Error | undefined;
      try {
        await beginWithBudget(client, { statementTimeoutMs: this.timeLeft(request) });
        this.timeLeft(request);
        const result = await client.query<Row>(LIST, [id]);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch((failure: Error) => (broken = failure));
        throw error;
      } finally {
        client.release(broken);
      }
    } finally {
      this.open -= 1;
    }
  }

  /** What a statement may take: the pool's own limit, or the rest of the request if that is less. */
  private timeLeft({ signal, endsAt }: OpenRequest): number {
    const left = Math.floor(endsAt - performance.now());
    if (signal.aborted || left < 1)
      throw new DatabaseUnavailable(new Error("The request closed before the lookup."));
    return Math.min(left, this.pool.options.statement_timeout || left);
  }
}
