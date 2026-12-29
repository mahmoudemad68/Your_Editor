import type { Pool, PoolClient } from "pg";
import {
  Timeline,
  applyInverse,
  restoreCommand,
  type ProjectId,
  type UserId,
} from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import { ProjectNotFoundError } from "../application/project-access.js";
import { SilenceReviewConflict } from "../application/silence-review.js";
import { TimelineConflict } from "../application/timeline-editor.js";
import {
  TimelineHistoryConflict,
  TimelineStateExpired,
  type TimelineMove,
  type TimelineVersion,
  type TimelineVersionKind,
  type TimelineVersionPort,
} from "../application/timeline-versions.js";
import { lockTimeline } from "./timeline-lock.js";

type Row = {
  version: number;
  kind: TimelineVersionKind;
  author_kind: "user" | "agent" | "system";
  actor_id: string | null;
  agent_run_id: string | null;
  summary: string[];
  source_version: number | null;
  state_sha256: string;
  available: boolean;
  created_at: Date;
};
type Head = Pick<Row, "version" | "state_sha256"> & {
  undo_version: number | null;
  redo_version: number | null;
};
/** A personal edit that is in effect in one of two versions and not in the other. */
type Crossed = { id: string; actor_id: string; reverted: boolean };

const COLUMNS = `v.version,v.kind,v.author_kind,v.actor_id,v.agent_run_id,v.summary,v.source_version,
  v.state_sha256,s.state_sha256 IS NOT NULL AS available,v.created_at`;
/** Each version with its state, unless retention removed that (migration 0038). */
const VERSIONS = `editing_timeline_versions v LEFT JOIN editing_timeline_snapshots s
  ON s.timeline_id=v.timeline_id AND s.state_sha256=v.state_sha256`;
const HEAD = `SELECT version,state_sha256,undo_version,redo_version FROM editing_timeline_versions
  WHERE timeline_id=$1 ORDER BY version DESC LIMIT 1`;
const entry = (row: Row): TimelineVersion => ({
  version: row.version,
  kind: row.kind,
  author:
    row.author_kind === "user"
      ? { kind: "user", id: row.actor_id! }
      : row.author_kind === "agent"
        ? { kind: "agent", runId: row.agent_run_id! }
        : { kind: "system" },
  commands: row.summary,
  sourceVersion: row.source_version,
  stateSha256: row.state_sha256,
  available: row.available,
  createdAt: row.created_at.toISOString(),
});
/** The version is only as good as its hash, like the current snapshot. */
function restored(row: { snapshot: unknown; state_sha256: string }): Timeline {
  if (row.snapshot === null) throw new TimelineStateExpired();
  const timeline = Timeline.restore(row.snapshot);
  if (contentHash(timeline.toSnapshot()) !== row.state_sha256)
    throw new Error("A stored timeline version does not match its hash.");
  return timeline;
}

/** Reads and moves along the versions that the triggers of migrations 0034 and 0038 append. */
export class PostgresTimelineVersions implements TimelineVersionPort {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(
    begin: "BEGIN" | "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query(begin);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** The personal edits that going from one version to another reverts or repeats. */
  private async crossed(
    client: PoolClient,
    timeline: string,
    from: number,
    to: number,
  ): Promise<Crossed[]> {
    return (
      await client.query<Crossed>(
        `SELECT r.id,r.actor_id,r.id=ANY(a.personal_edits) AS reverted
         FROM editing_timeline_versions a JOIN editing_timeline_versions b ON b.timeline_id=a.timeline_id
         CROSS JOIN LATERAL (
           SELECT id,actor_id FROM editing_caption_commands WHERE id=ANY(a.personal_edits||b.personal_edits)
           UNION ALL
           SELECT id,actor_id FROM editing_silence_commands WHERE id=ANY(a.personal_edits||b.personal_edits)) r
         WHERE a.timeline_id=$1 AND a.version=$2 AND b.version=$3
           AND (r.id=ANY(a.personal_edits))<>(r.id=ANY(b.personal_edits))`,
        [timeline, from, to],
      )
    ).rows;
  }

  history(project: ProjectId, timeline: string, before: number | null, limit: number) {
    return this.transaction("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", async (client) => {
      const found = await client.query(
        `SELECT t.id FROM editing_timelines t JOIN projects p ON p.id=t.project_id
         WHERE t.id=$1 AND t.project_id=$2 AND p.deleted_at IS NULL`,
        [timeline, project],
      );
      const head = (await client.query<Head>(HEAD, [timeline])).rows[0];
      if (!found.rowCount || !head) return null;
      const { rows } = await client.query<Row>(
        `SELECT ${COLUMNS} FROM ${VERSIONS}
         WHERE v.timeline_id=$1 AND ($2::integer IS NULL OR v.version<$2)
         ORDER BY v.version DESC LIMIT $3`,
        [timeline, before, limit],
      );
      const kept = (
        await client.query<{ version: number }>(
          `SELECT v.version FROM ${VERSIONS}
           WHERE v.timeline_id=$1 AND v.version=ANY($2::integer[]) AND s.state_sha256 IS NOT NULL`,
          [timeline, [head.undo_version, head.redo_version]],
        )
      ).rows.map((row) => row.version);
      const step = async (to: number | null) =>
        to === null || !kept.includes(to)
          ? null
          : {
              authors: (await this.crossed(client, timeline, head.version, to)).map(
                (edit) => edit.actor_id,
              ),
            };
      return {
        stateSha256: head.state_sha256,
        currentVersion: head.version,
        undo: await step(head.undo_version),
        redo: await step(head.redo_version),
        versions: rows.map(entry),
      };
    });
  }

  async read(project: ProjectId, timeline: string, version: number) {
    const row = (
      await this.pool.query<Row & { snapshot: unknown }>(
        `SELECT ${COLUMNS},s.snapshot FROM ${VERSIONS}
         JOIN editing_timelines t ON t.id=v.timeline_id JOIN projects p ON p.id=t.project_id
         WHERE v.timeline_id=$1 AND t.project_id=$2 AND v.version=$3 AND p.deleted_at IS NULL`,
        [timeline, project, version],
      )
    ).rows[0];
    return row ? { version: entry(row), timeline: restored(row) } : null;
  }

  move(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    expectedSha256: string,
    move: TimelineMove,
  ) {
    return this.transaction("BEGIN", async (client) => {
      const current = await lockTimeline(client, actor, project, timeline);
      if (current.stateSha256 !== expectedSha256) throw new TimelineConflict();
      const head = (await client.query<Head>(HEAD, [timeline])).rows[0]!;
      const version =
        move.kind === "restore"
          ? move.version
          : move.kind === "undo"
            ? head.undo_version
            : head.redo_version;
      if (version === null)
        throw new TimelineHistoryConflict(
          move.kind === "undo" ? "nothing_to_undo" : "nothing_to_redo",
        );
      const target = (
        await client.query<{ snapshot: unknown; state_sha256: string }>(
          `SELECT s.snapshot,v.state_sha256 FROM ${VERSIONS} WHERE v.timeline_id=$1 AND v.version=$2`,
          [timeline, version],
        )
      ).rows[0];
      if (!target) throw new ProjectNotFoundError();
      if (target.state_sha256 === current.stateSha256)
        return { stored: current, version: head.version };
      const destination = restored(target);
      // The same refusal as the caption and silence undo routes: such an edit is personal. A restore
      // can cross several edits, and says whether it would revert or repeat one of another user.
      const personal = await this.crossed(client, timeline, head.version, version),
        foreign = personal.filter((edit) => edit.actor_id !== actor);
      if (foreign.length)
        throw move.kind === "undo" ||
          (move.kind === "restore" && foreign.some((edit) => edit.reverted))
          ? new SilenceReviewConflict("not_undoable")
          : new TimelineHistoryConflict("not_redoable");
      const next = applyInverse(current.timeline, restoreCommand(current.timeline, destination));
      await client.query("SELECT set_config('editagent.timeline_change',$1,true)", [
        JSON.stringify(
          move.kind === "restore" ? { kind: move.kind, source: version } : { kind: move.kind },
        ),
      ]);
      await client.query(
        "UPDATE editing_timelines SET snapshot=$3::jsonb,state_sha256=$4 WHERE id=$1 AND project_id=$2",
        [timeline, project, JSON.stringify(next.toSnapshot()), target.state_sha256],
      );
      // The receipts of a personal edit say whether it is in effect, so its own routes agree.
      for (const reverted of [true, false]) {
        const ids = personal.filter((edit) => edit.reverted === reverted).map((edit) => edit.id),
          status = reverted ? "undone" : "committed";
        if (!ids.length) continue;
        await client.query(
          "UPDATE editing_caption_commands SET status=$2 WHERE id=ANY($1::uuid[])",
          [ids, status],
        );
        await client.query(
          `UPDATE editing_silence_commands
           SET status=$2,undone_at=CASE WHEN $2='undone' THEN now() END WHERE id=ANY($1::uuid[])`,
          [ids, status],
        );
      }
      return {
        stored: { timeline: next, stateSha256: target.state_sha256 },
        version: head.version + 1,
      };
    });
  }
}
