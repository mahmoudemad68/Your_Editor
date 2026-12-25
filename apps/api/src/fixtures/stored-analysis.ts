import { createHash } from "node:crypto";
import { analysisDocumentHash, type StoredAnalysisRow } from "@editagent/tool-sdk";

/** The columns that the writer and the trigger of migration 0033 leave for a document. */
export function analysisRow(document: unknown): StoredAnalysisRow {
  const text = JSON.stringify(document);
  return {
    document: text,
    document_sha256: analysisDocumentHash(document),
    document_text_sha256: createHash("sha256").update(text).digest("hex"),
  };
}
