import type { Pool, PoolClient } from "pg";
import {
  DomainError,
  EMPTY_CREATIVE_MEMORY,
  creativeMemory,
  isDefaultFont,
} from "@editagent/domain";
import {
  decideMemoryWrite,
  type CreativeMemoryStore,
  type CreativeMemoryWrite,
  type StoredCreativeMemory,
} from "../memory-store.js";
import { ToolError, checkedId } from "../validation.js";

/** The current memory of a project. A caller that already holds a transaction passes its client.
 * The caller authorizes: this is a query by project and nothing else. */
export async function readCreativeMemory(
  db: Pick<PoolClient, "query">,
  projectId: string,
): Promise<StoredCreativeMemory | null> {
  const row = (
    await db.query<{ revision: number; timeline_sha256: string | null; memory: unknown }>(
      `SELECT revision,timeline_sha256,memory FROM project_creative_memory
       WHERE project_id=$1 ORDER BY revision DESC LIMIT 1`,
      [projectId],
    )
  ).rows[0];
  if (!row) return null;
  return {
    revision: row.revision,
    timelineSha256: row.timeline_sha256,
    // Checked again on the way out, so a row that something else wrote is refused, not trusted.
    memory: creativeMemory(row.memory),
  };
}

export class PostgresCreativeMemoryStore implements CreativeMemoryStore {
  constructor(private readonly pool: Pool) {}
  read(projectId: string): Promise<StoredCreativeMemory | null> {
    checkedId(projectId);
    return readCreativeMemory(this.pool, projectId);
  }
  async record(
    { projectId, actorId, timelineId, executionId, origin, change }: CreativeMemoryWrite,
    signal?: AbortSignal,
  ) {
    for (const id of [projectId, actorId, timelineId, executionId]) if (id !== null) checkedId(id);
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      // The lock on the project puts two writers in order. It also keeps the access of the actor
      // and the project itself as they are until this commit.
      const access = await db.query<{ role: string }>(
        `SELECT m.role FROM projects p JOIN project_memberships m ON m.project_id=p.id
         WHERE p.id=$1 AND m.user_id=$2 AND p.deleted_at IS NULL
         FOR NO KEY UPDATE OF p FOR SHARE OF m`,
        [projectId, actorId],
      );
      if (!["owner", "editor"].includes(access.rows[0]?.role ?? "")) throw new ToolError("denied");
      let timelineSha256: string | null = null;
      if (timelineId !== null) {
        const timeline = await db.query<{ state_sha256: string }>(
          "SELECT state_sha256 FROM editing_timelines WHERE id=$1 AND project_id=$2",
          [timelineId, projectId],
        );
        if (!timeline.rows[0]) throw new ToolError("denied");
        timelineSha256 = timeline.rows[0].state_sha256;
      }
      const current = await readCreativeMemory(db, projectId),
        before = current?.memory ?? EMPTY_CREATIVE_MEMORY,
        memory = decideMemoryWrite(before, { origin, change });
      if (!memory) {
        await db.query("ROLLBACK");
        return {
          revision: current?.revision ?? 0,
          timelineSha256: current?.timelineSha256 ?? null,
          memory: before,
          changed: false,
        };
      }
      const fonts = Object.values(change.fonts ?? {}).filter(
        (id): id is string => typeof id === "string" && !isDefaultFont(id),
      );
      if (fonts.length) {
        const known = await db.query(
          "SELECT id FROM fonts WHERE project_id=$1 AND id=ANY($2::uuid[])",
          [projectId, fonts],
        );
        if (known.rowCount !== new Set(fonts).size)
          throw new DomainError("A font is not in the font list of this project.");
      }
      const revision = (current?.revision ?? 0) + 1;
      await db.query(
        `INSERT INTO project_creative_memory
           (project_id,revision,memory,timeline_id,timeline_sha256,origin,actor_id,execution_id)
         VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8)`,
        [
          projectId,
          revision,
          JSON.stringify(memory),
          timelineId,
          timelineSha256,
          origin,
          actorId,
          executionId,
        ],
      );
      signal?.throwIfAborted();
      await db.query("COMMIT");
      return { revision, timelineSha256, memory, changed: true };
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
}
