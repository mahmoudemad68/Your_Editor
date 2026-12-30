import { createHash } from "node:crypto";
import { analysisEvidenceHash } from "../validation.js";

/** What `storedAnalysis` needs of a `media_analyses a` row. The document stays PostgreSQL's text. */
export const STORED_ANALYSIS_COLUMNS =
  "a.document::text AS document,a.document_sha256,a.document_text_sha256";
export interface StoredAnalysisRow {
  readonly document: string;
  readonly document_sha256: string | null;
  readonly document_text_sha256: string | null;
}

/**
 * The document and its pin, which covers the sections that evidence is taken from. The pin is the one
 * recorded when the analysis was written, but only while the text read is byte for byte the text it
 * was recorded for: that check costs a few milliseconds, the canonical hash of a 30 minute analysis
 * over a hundred. In any other case (no hash recorded yet, or a document that was changed without it)
 * the pin is computed from what is really stored.
 */
export function storedAnalysis(row: StoredAnalysisRow): { document: unknown; sha256: string } {
  const document = JSON.parse(row.document) as unknown,
    recorded =
      row.document_sha256 !== null &&
      createHash("sha256").update(row.document).digest("hex") === row.document_text_sha256;
  return { document, sha256: recorded ? row.document_sha256 : analysisEvidenceHash(document) };
}
