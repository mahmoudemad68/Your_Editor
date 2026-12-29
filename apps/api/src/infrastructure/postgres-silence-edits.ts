import type { Pool, PoolClient } from "pg";
import { parseMediaAnalysis } from "@editagent/schemas";
import {
  applyCommand,
  applyInverse,
  type ProjectId,
  type Timeline,
  type UserId,
} from "@editagent/domain";
import {
  STORED_ANALYSIS_COLUMNS,
  contentHash,
  storedAnalysis,
  type StoredAnalysisRow,
} from "@editagent/tool-sdk";
import { SilenceReviewConflict, type SilenceEvidence } from "../application/silence-review.js";
import { TimelineConflict, type StoredTimeline } from "../application/timeline-editor.js";
import type {
  SilenceConfirmation,
  SilenceEditPort,
  SilenceReceipt,
} from "../application/timeline-silence.js";
import { lockTimeline } from "./timeline-lock.js";

type Row = {
  id: string;
  input_sha256: string;
  status: "committed" | "undone";
  confirmation: SilenceConfirmation;
  inverse: unknown;
  result_sha256: string;
};

/** Reviewed silence edits and their receipts. Each edit is one transaction. */
export class PostgresSilenceEdits implements SilenceEditPort {
  constructor(private readonly pool: Pool) {}

  evidence(project: ProjectId, asset: string) {
    return this.read(this.pool, project, asset, "");
  }

  private async read(
    client: Pick<Pool | PoolClient, "query">,
    project: string,
    asset: string,
    lock: "" | "FOR SHARE OF m,a",
  ): Promise<SilenceEvidence | null> {
    const row = (
      await client.query<StoredAnalysisRow & { source_sha256: string }>(
        `SELECT ${STORED_ANALYSIS_COLUMNS},a.source_sha256 FROM media_analyses a
         JOIN media_assets m ON m.id=a.media_asset_id AND m.project_id=a.project_id
         WHERE a.project_id=$1 AND a.media_asset_id=$2 AND a.source_sha256=m.content_sha256
         AND m.validation_status='validated' ${lock}`,
        [project, asset],
      )
    ).rows[0];
    if (!row) return null;
    const { document, sha256 } = storedAnalysis(row);
    return {
      document: parseMediaAnalysis(document),
      sourceSha256: row.source_sha256,
      analysisSha256: sha256,
    };
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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

  private async store(client: PoolClient, timeline: Timeline): Promise<StoredTimeline> {
    const snapshot = timeline.toSnapshot(),
      stateSha256 = contentHash(snapshot);
    await client.query(
      "UPDATE editing_timelines SET snapshot=$3::jsonb,state_sha256=$4 WHERE id=$1 AND project_id=$2",
      [timeline.id, timeline.projectId, JSON.stringify(snapshot), stateSha256],
    );
    return { timeline, stateSha256 };
  }

  commit(...[edit, decide]: Parameters<SilenceEditPort["commit"]>) {
    return this.transaction(async (client) => {
      const { actor, project, timeline, requestId } = edit,
        current = await lockTimeline(client, actor, project, timeline);
      // Under the timeline lock, so a concurrent repeat sees the finished edit.
      const prior = (
        await client.query<Row>(
          "SELECT * FROM editing_silence_commands WHERE project_id=$1 AND actor_id=$2 AND request_id=$3",
          [project, actor, requestId],
        )
      ).rows[0];
      if (prior) {
        if (prior.input_sha256 !== edit.inputSha256 || prior.status !== "committed")
          throw new SilenceReviewConflict("request_reused");
        return { stored: current, commandId: prior.id, confirmation: prior.confirmation };
      }
      const { command, confirmation } = await decide(current, (asset) =>
        this.read(client, project, asset, "FOR SHARE OF m,a"),
      );
      if (command.id !== edit.commandId || command.type !== "RemoveRanges")
        throw new Error("Unexpected reviewed silence command.");
      const applied = applyCommand(current.timeline, command),
        stored = await this.store(client, applied.timeline);
      const receipt = await client.query(
        `INSERT INTO editing_silence_commands(id,project_id,timeline_id,actor_id,request_id,input_sha256,
          basis_sha256,result_sha256,confirmation,command,inverse)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb) ON CONFLICT DO NOTHING`,
        [
          command.id,
          project,
          timeline,
          actor,
          requestId,
          edit.inputSha256,
          current.stateSha256,
          stored.stateSha256,
          JSON.stringify(confirmation),
          JSON.stringify(command),
          JSON.stringify(applied.inverse),
        ],
      );
      // The same request identity was used on another timeline at the same time.
      if (receipt.rowCount !== 1) throw new SilenceReviewConflict("request_reused");
      return { stored, commandId: command.id, confirmation };
    });
  }

  undo(actor: UserId, project: ProjectId, timeline: string, commandId: string, expected: string) {
    return this.transaction(async (client) => {
      const current = await lockTimeline(client, actor, project, timeline);
      const row = (
        await client.query<Row>(
          `SELECT * FROM editing_silence_commands
           WHERE id=$1 AND project_id=$2 AND timeline_id=$3 AND actor_id=$4 FOR UPDATE`,
          [commandId, project, timeline, actor],
        )
      ).rows[0];
      if (
        current.stateSha256 !== expected ||
        row?.status !== "committed" ||
        row.result_sha256 !== expected
      )
        throw new TimelineConflict();
      const stored = await this.store(client, applyInverse(current.timeline, row.inverse));
      await client.query(
        "UPDATE editing_silence_commands SET status='undone',undone_at=now() WHERE id=$1",
        [commandId],
      );
      return stored;
    });
  }

  async history(
    actor: UserId,
    project: ProjectId,
    timeline: string,
    stateSha256: string,
  ): Promise<readonly SilenceReceipt[]> {
    const { rows } = await this.pool.query<
      Pick<Row, "id" | "status" | "confirmation"> & { created_at: Date; undoable: boolean }
    >(
      `SELECT id,status,confirmation,created_at,
         (actor_id=$3 AND status='committed' AND result_sha256=$4) AS undoable
       FROM editing_silence_commands WHERE project_id=$1 AND timeline_id=$2
       ORDER BY created_at DESC,id DESC LIMIT 100`,
      [project, timeline, actor, stateSha256],
    );
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      createdAt: r.created_at.toISOString(),
      confirmation: r.confirmation,
      undoable: r.undoable,
    }));
  }
}
