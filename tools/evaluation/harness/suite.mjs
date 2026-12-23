/** Loads and checks the versioned inputs of a run: suite, thresholds, baseline and references. */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { URL } from "node:url";
import { contentHash } from "../../../packages/tool-sdk/dist/index.js";
import { overlapIntervals } from "../../audio/interval-metrics.mjs";
import { scopedMetricInputs } from "../scoped-inputs.mjs";
import { hashStream } from "../storage.mjs";
import { contentSha256, loadDataset, repositoryRoot, validateDataset } from "../validate.mjs";
import { METRICS } from "./metrics.mjs";

const require = createRequire(new URL("../../../packages/job-queue/package.json", import.meta.url)),
  Ajv = require("ajv/dist/2020.js");
export const harnessRoot = import.meta.dirname;
const ajv = new Ajv({ strict: true, allErrors: true, allowUnionTypes: true }),
  schema = JSON.parse(readFileSync(resolve(harnessRoot, "suite.schema.json"), "utf8"));
ajv.addSchema(schema);

export function checkDocument(kind, value) {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${kind}`);
  if (!validate(value)) throw new Error(`Invalid ${kind}: ${ajv.errorsText(validate.errors)}`);
  return value;
}
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** A committed suite name, or a path to a suite file. */
export function loadSuite(nameOrPath) {
  const file = /^[a-z][a-z0-9-]*$/.test(nameOrPath)
      ? resolve(harnessRoot, "suites", `${nameOrPath}.json`)
      : resolve(nameOrPath),
    bytes = readFileSync(file),
    suite = checkDocument("suite", JSON.parse(bytes));
  if (new Set(suite.items.map((i) => i.id)).size !== suite.items.length)
    throw new Error("Invalid suite: duplicate item ID");
  for (const item of suite.items) {
    if (!Object.hasOwn(suite.scenarios, item.scenario))
      throw new Error(`${item.id}: unknown scenario ${item.scenario}`);
    if (!Object.hasOwn(suite.fixturePlans, item.fixturePlan))
      throw new Error(`${item.id}: unknown fixture plan ${item.fixturePlan}`);
    if (item.constructedSilence && item.source.kind !== "fixture")
      throw new Error(`${item.id}: only a synthetic clip has silence known by construction`);
    if (BigInt(item.window.startUs) >= BigInt(item.window.endUs) || item.targetDurationUs === "0")
      throw new Error(`${item.id}: empty window or target`);
  }
  return { suite, sha256: createHash("sha256").update(bytes).digest("hex") };
}
export function loadThresholds(file = resolve(harnessRoot, "thresholds.json")) {
  const thresholds = checkDocument("thresholds", readJson(file)),
    known = METRICS.map((m) => m.id);
  for (const id of known)
    if (!Object.hasOwn(thresholds.metrics, id)) throw new Error(`No threshold for metric ${id}`);
  for (const id of Object.keys(thresholds.metrics))
    if (!known.includes(id)) throw new Error(`Threshold for unknown metric ${id}`);
  return thresholds;
}
export const baselinePath = (suiteId, plannerKind) =>
  resolve(harnessRoot, "baselines", `${suiteId}.${plannerKind}.json`);
/** Null when nobody has stored one for this suite and planner kind. A fixture baseline is never
 * used for a live run or the other way round. */
export function loadBaseline(suiteId, plannerKind, file = baselinePath(suiteId, plannerKind)) {
  if (!existsSync(file)) return null;
  const baseline = checkDocument("baseline", readJson(file));
  if (baseline.suite.id !== suiteId || baseline.planner.kind !== plannerKind)
    throw new Error("Baseline belongs to another suite or planner kind");
  return baseline;
}

export function loadValidDataset() {
  const dataset = loadDataset(),
    report = validateDataset(
      dataset.manifest,
      dataset.registry,
      dataset.documents,
      dataset.storageEvidence,
    );
  if (!report.DATASET_STRUCTURALLY_VALID)
    throw new Error(`Evaluation dataset is invalid: ${report.errors.join("; ")}`);
  return { ...dataset, sha256: report.DATASET_SHA256 };
}

const mediaFixtures = resolve(repositoryRoot, "tests/fixtures/media");
/** The pinned identity of an item's video, before any byte of it is read. */
export function resolveSource(item, dataset, root) {
  let source;
  if (item.source.kind === "dataset") {
    const entry = dataset.manifest.sources.find((s) => s.id === item.source.id);
    if (!entry) throw new Error(`${item.id}: unknown dataset source`);
    source = {
      kind: "dataset",
      id: entry.id,
      title: entry.source.title,
      attribution: entry.license.attribution,
      category: entry.category,
      language: entry.language,
      durationUs: entry.durationUs,
      sha256: entry.sha256,
      sizeBytes: entry.sizeBytes,
      path: root ? resolve(root, `${entry.id}.${entry.extension}`) : null,
    };
  } else {
    const entry = readJson(resolve(mediaFixtures, "manifest.json")).fixtures.find(
      (f) => f.name === item.source.id && f.expected,
    );
    if (!entry) throw new Error(`${item.id}: unknown media fixture`);
    source = {
      kind: "fixture",
      id: entry.name,
      title: entry.purpose,
      attribution: "Synthetic CC0 clip",
      category: "synthetic",
      language: "und",
      durationUs: String(entry.expected.durationUs),
      sha256: entry.sha256,
      sizeBytes: String(entry.bytes),
      path: resolve(mediaFixtures, entry.file),
    };
  }
  if (BigInt(item.window.endUs) > BigInt(source.durationUs))
    throw new Error(`${item.id}: window ends after the video`);
  return source;
}
/** Null when the exact pinned bytes are there, otherwise why the video cannot be used. */
export async function sourceProblem(source) {
  if (!source.path) return "No dataset directory was given (--root).";
  if (!existsSync(source.path)) return "The video is not in the dataset directory.";
  const actual = await hashStream(createReadStream(source.path));
  return actual.sha256 === source.sha256 && actual.sizeBytes === source.sizeBytes
    ? null
    : "The local bytes differ from the pinned SHA-256.";
}

/** Everything that decides whether two results of one item may be compared. The prompt template
 * and the model are left out on purpose: their effect is what a run measures. */
export function itemIdentity(suite, item, source, plannerKind) {
  return contentHash({
    sourceSha256: source.sha256,
    window: item.window,
    targetDurationUs: item.targetDurationUs,
    composition: suite.composition,
    scenario: suite.scenarios[item.scenario],
    fixturePlan: plannerKind === "fixture" ? suite.fixturePlans[item.fixturePlan] : null,
  });
}

function approvedGold(type, item, source, dataset, label) {
  if (source.kind !== "dataset")
    return { reason: `A synthetic clip has no approved ${label} reference.` };
  const entry = dataset.manifest.sources.find((s) => s.id === source.id),
    artifact = entry.referenceArtifacts.find((a) => a.type === type),
    gold = artifact && dataset.documents.get(artifact.metadataPath).data;
  if (gold?.review.status !== "approved")
    return { reason: `The dataset has no approved ${label} reference for this video.` };
  if (
    BigInt(gold.scope.startUs) < BigInt(item.window.startUs) ||
    BigInt(gold.scope.endUs) > BigInt(item.window.endUs)
  )
    return { reason: `The edited window does not cover the approved ${label} scope.` };
  const decision = dataset.manifest.ownerDecision ?? null;
  return {
    scoped: (predictions) => {
      const inputs = scopedMetricInputs(type, gold, entry, predictions, decision);
      return {
        ...inputs,
        basis:
          inputs.provenance === "human_created"
            ? "human_created"
            : `${inputs.provenance} (${decision.id})`,
      };
    },
  };
}
export function silenceReference(item, source, dataset) {
  if (item.constructedSilence) {
    const { basis, intervals: gold } = item.constructedSilence;
    return {
      available: true,
      inputs: (removed) => ({
        scope: item.window,
        gold,
        predictions: overlapIntervals(removed, [item.window]).tp,
        basis,
      }),
    };
  }
  const { reason, scoped } = approvedGold("silence_labels", item, source, dataset, "silence");
  return reason ? { available: false, reason } : { available: true, inputs: scoped };
}
export const wordReference = (item, source, dataset) =>
  approvedGold("word_alignment", item, source, dataset, "word");

/** Spans that must survive the edit, chosen and approved by a person before the run. None exist
 * for evaluation-dataset-v1, and nothing here derives them. */
export function requiredContent(
  source,
  dataset,
  startedAt,
  directory = resolve(repositoryRoot, "docs/evaluation/required-content"),
) {
  const file = resolve(directory, `${source.id}.json`);
  if (source.kind !== "dataset" || !existsSync(file))
    return {
      available: false,
      reason: "No human-approved required-content spans exist for this video.",
    };
  const document = readJson(file),
    evidence = document.review?.evidence;
  if (
    document.type !== "required_content" ||
    document.sourceId !== source.id ||
    document.sourceSha256 !== source.sha256 ||
    document.datasetVersion !== dataset.manifest.datasetVersion ||
    document.createdBy !== "human" ||
    document.review?.status !== "approved" ||
    evidence?.humanAttestation !== true ||
    evidence.decision !== "approved" ||
    evidence.reviewedContentSha256 !== contentSha256(document) ||
    !(Date.parse(evidence.reviewedAt) < startedAt) ||
    !document.spans?.length ||
    document.spans.some(
      (s) =>
        typeof s.rationale !== "string" ||
        !s.rationale.trim() ||
        BigInt(s.endUs) > BigInt(source.durationUs),
    )
  )
    throw new Error(`${source.id}: required content needs current approved human-selected spans`);
  return { available: true, spans: document.spans };
}
