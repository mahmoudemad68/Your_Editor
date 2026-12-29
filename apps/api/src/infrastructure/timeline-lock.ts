import type { PoolClient } from "pg";
import { Timeline } from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import { TimelineConflict, type StoredTimeline } from "../application/timeline-editor.js";

/**
 * Locks one timeline until the transaction ends, together with the actor's current Owner or Editor
 * membership, so an edit is ordered with other edits, revocation and project deletion. It also names
 * the actor as the author of the version that migration 0034 appends when the transaction commits.
 */
export async function lockTimeline(
  client: PoolClient,
  actor: string,
  project: string,
  timeline: string,
): Promise<StoredTimeline> {
  await client.query("SET LOCAL lock_timeout='3s'");
  const row = (
    await client.query<{ snapshot: unknown; state_sha256: string }>(
      `SELECT t.snapshot,t.state_sha256,set_config('editagent.timeline_actor',m.user_id::text,true)
       FROM editing_timelines t JOIN projects p ON p.id=t.project_id
       JOIN project_memberships m ON m.project_id=p.id WHERE t.id=$1 AND p.id=$2 AND p.deleted_at IS NULL
       AND m.user_id=$3 AND m.role IN ('owner','editor') FOR UPDATE OF t FOR SHARE OF p,m`,
      [timeline, project, actor],
    )
  ).rows[0];
  if (!row || contentHash(row.snapshot) !== row.state_sha256) throw new TimelineConflict();
  return { timeline: Timeline.restore(row.snapshot), stateSha256: row.state_sha256 };
}
