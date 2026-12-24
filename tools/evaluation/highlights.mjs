/** US-307: the registered `content_retention` metric and its report (docs/evaluation/METRICS.md).
 *
 *   node tools/evaluation/highlights.mjs [--references <file.json>] [--results <file.json>]
 *
 * References are required-content spans that a person selected and approved before the result
 * existed. Dataset v1 has none, so without --references the report says so and gives no score.
 * This file never derives a reference from a transcript, a model or a candidate reel. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { intervalDuration, overlapIntervals } from "../audio/interval-metrics.mjs";
import { contentSha256, loadDataset } from "./validate.mjs";

export const METRIC_ID = "content_retention";

const ratio = (part, whole) => (whole === 0n ? null : Number((part * 1_000_000n) / whole) / 1e6);
/** Half-open integer-microsecond unions in source coordinates. Repeated content counts once and
 * reordered content counts as retained. Without a required span there is nothing to measure. */
export function contentRetention(required, retained) {
  const { tp, fn } = overlapIntervals(retained, required),
    retainedUs = intervalDuration(tp),
    requiredUs = retainedUs + intervalDuration(fn);
  return {
    requiredUs: String(requiredUs),
    retainedUs: String(retainedUs),
    retention: ratio(retainedUs, requiredUs),
    lost: fn,
  };
}

/** Source spans that an edited timeline still shows. Playback is 1:1, so in and out points are
 * the output-to-source mapping. */
export function retainedSpans(snapshot, sourceAssetId) {
  return snapshot.tracks
    .flatMap((t) => t.clips)
    .filter((c) => c.kind === "video" && c.sourceId === sourceAssetId)
    .map((c) => ({ startUs: c.inPoint, endUs: c.outPoint }));
}

function inside(spans, durationUs, label) {
  if (!Array.isArray(spans)) throw new Error(`${label}: spans are missing`);
  // Also rejects malformed and empty spans.
  overlapIntervals(spans, []);
  if (spans.some((s) => BigInt(s.endUs) > BigInt(durationUs)))
    throw new Error(`${label}: span outside the source`);
}
function boundSource(manifest, item, label) {
  const source = manifest.sources.find((s) => s.id === item?.sourceId);
  if (!source || item.sourceSha256 !== source.sha256)
    throw new Error(`${label}: unknown source or different source bytes`);
  return source;
}
function checkedReference(manifest, reference) {
  const source = boundSource(manifest, reference, "Reference"),
    label = `Reference ${source.id}`,
    evidence = reference.review?.evidence;
  if (reference.type !== "required_content" || reference.datasetVersion !== manifest.datasetVersion)
    throw new Error(`${label}: type or dataset version differs`);
  if (
    reference.createdBy !== "human" ||
    reference.review?.status !== "approved" ||
    evidence?.humanAttestation !== true ||
    evidence.decision !== "approved" ||
    evidence.reviewedContentSha256 !== contentSha256(reference) ||
    Number.isNaN(Date.parse(evidence.reviewedAt))
  )
    throw new Error(`${label}: requires current approved human-selected spans`);
  inside(reference.spans, source.durationUs, label);
  if (
    !reference.spans.length ||
    reference.spans.some((s) => typeof s.rationale !== "string" || !s.rationale.trim())
  )
    throw new Error(`${label}: every span needs the reviewer's rationale`);
  return { source, reference, approvedAt: Date.parse(evidence.reviewedAt) };
}
function uniqueSources(items, label) {
  if (new Set(items.map((i) => i.source.id)).size !== items.length)
    throw new Error(`${label}: more than one for a source`);
}

/** `results`: { sourceId, sourceSha256, createdAt, retained: [{ startUs, endUs }] } for each edit. */
export function contentRetentionReport({ manifest, registry }, references = [], results = []) {
  if (!registry.metrics.some((m) => m.id === METRIC_ID)) throw new Error("Unregistered metric");
  const checked = references.map((r) => checkedReference(manifest, r));
  uniqueSources(checked, "Reference");
  const edits = results.map((r) => {
    const source = boundSource(manifest, r, "Result");
    inside(r.retained, source.durationUs, `Result ${source.id}`);
    return { source, result: r };
  });
  uniqueSources(edits, "Result");
  const clips = [],
    missingResults = [];
  for (const { source, reference, approvedAt } of checked) {
    const result = edits.find((e) => e.source.id === source.id)?.result;
    if (!result) {
      missingResults.push(source.id);
      continue;
    }
    // Spans chosen after seeing the edit would measure agreement with the edit.
    if (!(approvedAt < Date.parse(result.createdAt)))
      throw new Error(`Reference ${source.id}: must be approved before the result was created`);
    clips.push({
      sourceId: source.id,
      language: source.language,
      referenceSha256: contentSha256(reference),
      ...contentRetention(reference.spans, result.retained),
    });
  }
  const sum = (key) => clips.reduce((n, c) => n + BigInt(c[key]), 0n),
    requiredUs = sum("requiredUs"),
    retainedUs = sum("retainedUs"),
    status = !checked.length
      ? "NO_HUMAN_REFERENCES"
      : missingResults.length
        ? "INCOMPLETE_RESULTS"
        : "MEASURED";
  return {
    metric: METRIC_ID,
    datasetVersion: manifest.datasetVersion,
    status,
    // A score over only some of the referenced clips would hide the others.
    score: status === "MEASURED" ? ratio(retainedUs, requiredUs) : null,
    requiredUs: String(requiredUs),
    retainedUs: String(retainedUs),
    clips,
    missingResults,
    sourcesWithoutReference: manifest.sources
      .filter((s) => !checked.some((c) => c.source.id === s.id))
      .map((s) => s.id),
  };
}

function argument(name) {
  const at = process.argv.indexOf(name);
  if (at < 0) return [];
  const file = process.argv[at + 1];
  if (!file) throw new Error(`${name} needs a file`);
  const value = JSON.parse(readFileSync(resolve(file), "utf8"));
  if (!Array.isArray(value)) throw new Error(`${name}: expected a JSON array`);
  return value;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(
    JSON.stringify(
      contentRetentionReport(loadDataset(), argument("--references"), argument("--results")),
      null,
      2,
    ),
  );
