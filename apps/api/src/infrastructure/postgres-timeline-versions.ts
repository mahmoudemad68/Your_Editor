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
  type TimelineMove,
  type TimelineStep,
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
  created_at: Date;
};
type Head = Pick<Row, "version" | "state_sha256"> & {
  undo_version: number | null;
  redo_version: number | null;
};
type Step = TimelineStep & { readonly commandId: string | null };

const COLUMNS =
  "v.version,v.kind,v.author_kind,v.actor_id,v.agent_run_id,v.summary,v.source_version,v.state_sha256,v.created_at";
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
  createdAt: row.created_at.toISOString(),
});
/** The version is only as good as its hash, like the current snapshot. */
function restored(row: { snapshot: unknown; state_sha256: string }): Timeline {
  const timeline = Timeline.restore(row.snapshot);
  if (contentHash(timeline.toSnapshot()) !== row.state_sha256)
    throw new Error("A stored timeline version does not match its hash.");
  return timeline;
}

/** Reads and moves along the versions that the triggers of migration 0034 append. */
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

  /** The edit that produced a version's state, and who alone may undo or redo it. */
  private async step(client: PoolClient, timeline: string, version: number): Promise<Step> {
    const row = (
      await client.query<{ command_id: string | null; owned_by: string | null }>(
        `SELECT e.commands->0->>'id' AS command_id,coalesce(c.actor_id,s.actor_id) AS owned_by
         FROM editing_timeline_versions v JOIN editing_timeline_versions e ON e.timeline_id=v.timeline_id
           AND e.version=CASE WHEN v.kind IN ('undo','redo') THEN v.source_version ELSE v.version END
         LEFT JOIN editing_caption_commands c ON c.id=(e.commands->0->>'id')::uuid
         LEFT JOIN editing_silence_commands s ON s.id=(e.commands->0->>'id')::uuid
         WHERE v.timeline_id=$1 AND v.version=$2`,
        [timeline, version],
      )
    ).rows[0];
    return { commandId: row?.command_id ?? null, ownedBy: row?.owned_by ?? null };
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
        `SELECT ${COLUMNS} FROM editing_timeline_versions v
         WHERE v.timeline_id=$1 AND ($2::integer IS NULL OR v.version<$2)
         ORDER BY v.version DESC LIMIT $3`,
        [timeline, before, limit],
      );
      return {
        stateSha256: head.state_sha256,
        currentVersion: head.version,
        undo: head.undo_version === null ? null : await this.step(client, timeline, head.version),
        redo:
          head.redo_version === null ? null : await this.step(client, timeline, head.redo_version),
        versions: rows.map(entry),
      };
    });
  }

  async read(project: ProjectId, timeline: string, version: number) {
    const row = (
      await this.pool.query<Row & { snapshot: unknown }>(
        `SELECT ${COLUMNS},v.snapshot FROM editing_timeline_versions v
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
      let version: number, step: Step | null;
      if (move.kind === "restore") {
        version = move.version;
        step = null;
      } else {
        const target = move.kind === "undo" ? head.undo_version : head.redo_version;
        if (target === null)
          throw new TimelineHistoryConflict(
            move.kind === "undo" ? "nothing_to_undo" : "nothing_to_redo",
          );
        version = target;
        step = await this.step(client, timeline, move.kind === "undo" ? head.version : target);
        // The same refusal as the caption and silence undo routes: such an edit is personal.
        if (step.ownedBy !== null && step.ownedBy !== actor)
          throw move.kind === "undo"
            ? new SilenceReviewConflict("not_undoable")
            : new TimelineHistoryConflict("not_redoable");
      }
      const target = (
        await client.query<{ snapshot: unknown; state_sha256: string }>(
          "SELECT snapshot,state_sha256 FROM editing_timeline_versions WHERE timeline_id=$1 AND version=$2",
          [timeline, version],
        )
      ).rows[0];
      if (!target) throw new ProjectNotFoundError();
      if (target.state_sha256 === current.stateSha256)
        return { stored: current, version: head.version };
      const next = applyInverse(
        current.timeline,
        restoreCommand(current.timeline, restored(target)),
      );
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
      if (step?.ownedBy) {
        const status = move.kind === "undo" ? "undone" : "committed";
        await client.query("UPDATE editing_caption_commands SET status=$2 WHERE id=$1", [
          step.commandId,
          status,
        ]);
        await client.query(
          `UPDATE editing_silence_commands
           SET status=$2,undone_at=CASE WHEN $2='undone' THEN now() END WHERE id=$1`,
          [step.commandId, status],
        );
      }
      return {
        stored: { timeline: next, stateSha256: target.state_sha256 },
        version: head.version + 1,
      };
    });
  }
}
