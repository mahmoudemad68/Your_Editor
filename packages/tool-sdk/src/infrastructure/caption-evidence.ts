import type { Pool } from "pg";
import { parseMediaAnalysis } from "@editagent/schemas";
import { captionWords, type FaceObservation } from "@editagent/domain";
import { ToolError, checkedId } from "../validation.js";
import type { BrollEvidenceReader } from "../broll-tool.js";
import type { CaptionEvidenceReader } from "../caption-tools.js";
import {
  STORED_ANALYSIS_COLUMNS,
  storedAnalysis,
  type StoredAnalysisRow,
} from "./stored-analysis.js";

/** Read persisted, current source-bound evidence. No inference, network or caller words. */
export class PostgresCaptionEvidence implements CaptionEvidenceReader, BrollEvidenceReader {
  constructor(private readonly pool: Pick<Pool, "query">) {}
  async read(
    project: string,
    asset: string,
    sha: string,
    documentSha: string,
    signal: AbortSignal,
  ) {
    const { version, durationUs, words } = await this.load(
      project,
      asset,
      { sha, documentSha },
      signal,
    );
    return { version, durationUs, words };
  }
  /** The evidence that is stored now, with the pins that `read` takes. */
  async current(project: string, asset: string, signal: AbortSignal) {
    const { faces: _, ...evidence } = await this.load(project, asset, null, signal);
    return evidence;
  }
  /** The words and the faces of the same document (US-413). */
  async broll(
    project: string,
    asset: string,
    sha: string,
    documentSha: string,
    signal: AbortSignal,
  ) {
    const { durationUs, words, faces } = await this.load(
      project,
      asset,
      { sha, documentSha },
      signal,
    );
    return {
      durationUs,
      words: words.map((w) => ({
        text: w.text,
        startUs: BigInt(w.startUs),
        endUs: BigInt(w.endUs),
      })),
      faces: faces && faces(),
    };
  }
  private async load(
    project: string,
    asset: string,
    pin: { readonly sha: string; readonly documentSha: string } | null,
    signal: AbortSignal,
  ) {
    checkedId(project);
    checkedId(asset);
    signal.throwIfAborted();
    const row = (
      await this.pool.query<StoredAnalysisRow & { source_sha256: string; duration: string }>(
        `SELECT ${STORED_ANALYSIS_COLUMNS},a.source_sha256,m.duration FROM media_analyses a JOIN media_assets m ON m.id=a.media_asset_id AND m.project_id=a.project_id
       WHERE a.project_id=$1 AND a.media_asset_id=$2 AND a.source_sha256=m.content_sha256
       AND ($3::text IS NULL OR a.source_sha256=$3)
       AND m.validation_status='validated'`,
        [project, asset, pin && pin.sha],
      )
    ).rows[0];
    if (!row) throw new ToolError("invalid_subject");
    const stored = storedAnalysis(row),
      sourceSha256 = row.source_sha256;
    if (pin && (sourceSha256 !== pin.sha || stored.sha256 !== pin.documentSha))
      throw new ToolError("invalid_subject");
    let document;
    try {
      document = parseMediaAnalysis(stored.document);
    } catch {
      throw new ToolError("invalid_subject");
    }
    const { transcript, faces } = document.sections;
    if (
      document.mediaAssetId !== asset ||
      document.source.sha256 !== sourceSha256 ||
      document.source.durationUs !== row.duration ||
      transcript.status !== "completed" ||
      transcript.provenance.model?.name !== "faster-whisper-small"
    )
      throw new ToolError("invalid_subject");
    // The initial caption qualification accepts the existing pinned Small path only.
    // Tiny Arabic and unavailable/untrustworthy alignment never become fabricated captions.
    signal.throwIfAborted();
    const words = transcript.data.segments.flatMap((s) =>
      s.words.map((w) => ({
        text: w.text,
        startUs: w.startUs,
        endUs: w.endUs,
        confidence: w.confidence ?? null,
      })),
    );
    return {
      sourceSha256,
      documentSha256: stored.sha256,
      version: document.schemaVersion,
      durationUs: row.duration,
      // A completed analysis may have recognized no speech. That is evidence too, and each caller
      // refuses it with its own reason; the caption validator accepts only a non-empty track.
      words: words.length ? captionWords(words, row.duration) : [],
      // Only on demand: a long video has a hundred thousand of them.
      faces:
        faces.status === "completed"
          ? (): FaceObservation[] =>
              faces.data.tracks.flatMap((t) =>
                t.observations.map((o) => ({
                  atUs: BigInt(o.atUs),
                  height: o.boundingBox.height,
                  confidence: o.confidence,
                })),
              )
          : null,
    };
  }
}
