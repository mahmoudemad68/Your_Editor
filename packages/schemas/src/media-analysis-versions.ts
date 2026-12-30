import { MediaAnalysisSchema } from "./media-analysis.generated.js";
import { MediaAnalysisSchema as MediaAnalysisV1_1Schema } from "./media-analysis-v1_1.generated.js";
import { MediaAnalysisSchema as MediaAnalysisV1_2Schema } from "./media-analysis-v1_2.generated.js";
import { MediaAnalysisSchema as MediaAnalysisV1_3Schema } from "./media-analysis-v1_3.generated.js";

/** Persisted versions are exact contracts, never a best-effort latest-version fallback. */
export const validateMediaAnalysisV1 = (document: unknown) => MediaAnalysisSchema.parse(document);
export const validateMediaAnalysisV1_1 = (document: unknown) =>
  MediaAnalysisV1_1Schema.parse(document);
export const validateMediaAnalysisV1_2 = (document: unknown) =>
  MediaAnalysisV1_2Schema.parse(document);
export const validateMediaAnalysisV1_3 = (document: unknown) =>
  MediaAnalysisV1_3Schema.parse(document);

export function parseMediaAnalysis(document: unknown) {
  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document) ||
    !Object.hasOwn(document, "schemaVersion")
  )
    throw new Error("Missing MediaAnalysis version.");
  const version = (document as { schemaVersion: unknown }).schemaVersion;
  if (version === "1.0.0") return validateMediaAnalysisV1(document);
  if (version === "1.1.0") return validateMediaAnalysisV1_1(document);
  if (version === "1.2.0") return validateMediaAnalysisV1_2(document);
  if (version === "1.3.0") return validateMediaAnalysisV1_3(document);
  throw new Error("Unsupported MediaAnalysis version.");
}

/** Both parsers create boundary values; caller input is never mutated or supplemented. */
export function migrateMediaAnalysisV1ToV1_1(document: unknown) {
  const validated = validateMediaAnalysisV1(document);
  return validateMediaAnalysisV1_1({ ...validated, schemaVersion: "1.1.0" });
}

/** Upgrade the envelope only; never invent local language observations for old receipts. */
export function migrateMediaAnalysisToV1_2(document: unknown) {
  const validated = parseMediaAnalysis(document);
  if (validated.schemaVersion === "1.3.0") throw new Error("MediaAnalysis cannot be downgraded.");
  return validateMediaAnalysisV1_2({ ...validated, schemaVersion: "1.2.0" });
}

/** Upgrade the envelope only; a transcript analyzed before 1.3.0 keeps no disfluency field. */
export function migrateMediaAnalysisToV1_3(document: unknown) {
  const validated = parseMediaAnalysis(document);
  return validateMediaAnalysisV1_3({ ...validated, schemaVersion: "1.3.0" });
}

/** Sections that no caption, silence, ducking or range evidence is taken from. */
const NOT_EVIDENCE = ["scenes", "faces", "objects"] as const;

/**
 * The part of a stored analysis that evidence pins cover: the source, the transcript and the sound,
 * with everything else in the document except the sections above. Those count as not analysed, so a
 * faces job does not change the pin, and a document without them keeps the pin it always had.
 * Unvalidated input is returned as it is where it has another shape.
 */
export function analysisEvidence(document: unknown): unknown {
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (!record(document) || !record(document["sections"])) return document;
  const sections = { ...document["sections"] };
  for (const name of NOT_EVIDENCE)
    if (Object.hasOwn(sections, name)) sections[name] = { status: "not_available" };
  return { ...document, sections };
}
