import type { Pool } from "pg";
import { parseMediaAnalysis } from "@editagent/schemas";
import { ToolError, checkedId } from "../validation.js";
import type { AudioEvidenceReader } from "../audio-tools.js";
import {
  STORED_ANALYSIS_COLUMNS,
  storedAnalysis,
  type StoredAnalysisRow,
} from "./stored-analysis.js";

/** Reads validated media rows and persisted voice activity. No detection and no caller regions. */
export class PostgresAudioEvidence implements AudioEvidenceReader {
  constructor(private readonly pool: Pick<Pool, "query">) {}
  async music(project: string, asset: string, signal: AbortSignal) {
    checkedId(project);
    checkedId(asset);
    signal.throwIfAborted();
    const row = (
      await this.pool.query<{ kind: "video" | "audio"; duration: string }>(
        `SELECT kind,duration FROM media_assets WHERE project_id=$1 AND id=$2
         AND kind IN ('video','audio') AND upload_state='uploaded' AND inspection_status='completed'
         AND validation_status='validated' AND validation_source_sha256=content_sha256
         AND audio_codec IS NOT NULL AND duration IS NOT NULL`,
        [project, asset],
      )
    ).rows[0];
    if (!row) throw new ToolError("invalid_subject");
    signal.throwIfAborted();
    return { kind: row.kind, durationUs: row.duration };
  }
  async speech(
    project: string,
    asset: string,
    sha: string,
    documentSha: string,
    signal: AbortSignal,
  ) {
    checkedId(project);
    checkedId(asset);
    signal.throwIfAborted();
    const row = (
      await this.pool.query<StoredAnalysisRow & { duration: string }>(
        `SELECT ${STORED_ANALYSIS_COLUMNS},m.duration FROM media_analyses a JOIN media_assets m ON m.id=a.media_asset_id AND m.project_id=a.project_id
         WHERE a.project_id=$1 AND a.media_asset_id=$2 AND a.source_sha256=$3 AND m.content_sha256=$3
         AND m.validation_status='validated'`,
        [project, asset, sha],
      )
    ).rows[0];
    if (!row) throw new ToolError("invalid_subject");
    const stored = storedAnalysis(row);
    if (stored.sha256 !== documentSha) throw new ToolError("invalid_subject");
    let document;
    try {
      document = parseMediaAnalysis(stored.document);
    } catch {
      throw new ToolError("invalid_subject");
    }
    const { audio } = document.sections,
      speech = audio.status === "completed" ? audio.data.speech : undefined;
    if (
      document.mediaAssetId !== asset ||
      document.source.sha256 !== sha ||
      document.source.durationUs !== row.duration ||
      !speech ||
      speech.source.sourceSha256 !== sha ||
      // A partial scope says nothing about speech outside it.
      speech.source.scopeStartUs !== "0" ||
      speech.source.scopeEndUs !== row.duration
    )
      throw new ToolError("invalid_subject");
    signal.throwIfAborted();
    return {
      durationUs: row.duration,
      regions: speech.speechRegions.map(({ startUs, endUs }) => ({ startUs, endUs })),
    };
  }
}
