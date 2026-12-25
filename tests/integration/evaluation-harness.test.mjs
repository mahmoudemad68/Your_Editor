/** The evaluation harness (US-320): metrics, regressions, report, planner choice and the CLI. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { initialTimeline, runAgent } from "../../tools/evaluation/harness/agent.mjs";
import {
  METRICS,
  measureAll,
  medianMs,
  metricDefinitions,
  notAvailable,
  p95Ms,
  poolAll,
  removedRanges,
  retainedRanges,
} from "../../tools/evaluation/harness/metrics.mjs";
import { createPlanner } from "../../tools/evaluation/harness/planners.mjs";
import {
  baselineFrom,
  compareMetric,
  compareRun,
} from "../../tools/evaluation/harness/regression.mjs";
import { escapeHtml, formatValue, renderReport } from "../../tools/evaluation/harness/report.mjs";
import { attention, captionReference, runSuite } from "../../tools/evaluation/harness/run.mjs";
import {
  baselinePath,
  checkDocument,
  harnessRoot,
  itemIdentity,
  loadBaseline,
  loadSuite,
  loadThresholds,
  loadValidDataset,
  requiredContent,
  resolveSource,
  silenceReference,
  wordReference,
} from "../../tools/evaluation/harness/suite.mjs";
import { contentSha256, repositoryRoot } from "../../tools/evaluation/validate.mjs";
import { packagedPrompts } from "../../packages/agent-core/dist/index.js";

const clone = (value) => JSON.parse(JSON.stringify(value)),
  dataset = loadValidDataset(),
  definitions = metricDefinitions(dataset.registry),
  thresholds = loadThresholds(),
  span = (startUs, endUs) => ({ startUs: String(startUs), endUs: String(endUs) });
function temporary(t) {
  const directory = mkdtempSync(resolve(tmpdir(), "evaluation-harness-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** One finished item with every input present. Tests change the part they are about. */
const scope = span(0, 10_000_000);
const finished = (change = {}) => ({
  language: "en",
  targetDurationUs: "10000000",
  render: { attempted: true, succeeded: true, backend: "ffmpeg", durationUs: "10000000" },
  edit: {
    retained: [span(0, 4_000_000), span(6_000_000, 10_000_000)],
    removed: [span(4_000_000, 6_000_000)],
  },
  silence: {
    available: true,
    inputs: (predictions) => ({
      scope,
      gold: [span(5_000_000, 7_000_000)],
      predictions,
      basis: "test",
    }),
  },
  captions: {
    available: true,
    basis: "test",
    scores: {
      substitutions: 1,
      deletions: 1,
      insertions: 0,
      referenceWords: 8,
      matchedWords: 6,
      startErrorsUs: [10_000, 20_000, 30_000, 40_000, 50_000, 900_000],
      endErrorsUs: [1000, 2000, 3000],
      unicodeVersion: "15.0.0",
    },
  },
  requiredContent: { available: true, spans: [span(0, 2_000_000), span(3_000_000, 5_000_000)] },
  ...change,
});
const metric = (id, change) => measureAll(finished(change))[id];

test("every metric has a published definition and a threshold", () => {
  assert.deepEqual(
    METRICS.map((m) => m.id),
    [
      "render_success_rate",
      "duration_accuracy",
      "silence_removal_accuracy",
      "caption_wer",
      "caption_sync_error",
      "content_retention",
    ],
  );
  for (const d of definitions) {
    assert.ok(d.name && d.definition && d.formula && d.unit);
    assert.match(d.direction, /^(maximize|minimize)$/);
  }
  assert.throws(() => metricDefinitions({ metrics: [] }), /not in the evaluation registry/);
});

test("render success counts attempts, and a render that never started is not a failure", () => {
  assert.equal(metric("render_success_rate").value, 1);
  const failed = metric("render_success_rate", {
    render: { attempted: true, succeeded: false, backend: "ffmpeg", reason: "ffmpeg_timeout" },
  });
  assert.equal(failed.value, 0);
  assert.equal(failed.diagnostics.failure, "ffmpeg_timeout");
  assert.deepEqual(
    metric("render_success_rate", {
      render: { attempted: false, succeeded: false, reason: "No video." },
    }),
    notAvailable("No video."),
  );
});

test("duration accuracy measures the output in both directions and never goes below zero", () => {
  const at = (durationUs) =>
    metric("duration_accuracy", { render: { attempted: true, succeeded: true, durationUs } });
  assert.equal(at("10000000").value, 1);
  assert.equal(at("9000000").value, 0.9);
  assert.equal(at("11000000").value, 0.9);
  assert.equal(at("11000000").diagnostics.errorUs, "1000000");
  assert.equal(at("50000000").value, 0);
  const failed = metric("duration_accuracy", {
    render: { attempted: true, succeeded: false, reason: "ffmpeg_exit" },
  });
  assert.equal(failed.value, null);
  assert.match(failed.reason, /render failed/);
});

test("silence removal is an F1 over removed time, and reports the speech it cost", () => {
  const { value, diagnostics } = metric("silence_removal_accuracy");
  assert.equal(value, 0.5);
  assert.equal(diagnostics.tpUs, "1000000");
  assert.equal(diagnostics.fpUs, "1000000");
  assert.equal(diagnostics.fnUs, "1000000");
  assert.equal(diagnostics.speechUs, "8000000");
  assert.equal(diagnostics.speechRemovalRate, 0.125);
  const nothingRemoved = metric("silence_removal_accuracy", {
    edit: { retained: [scope], removed: [] },
  });
  assert.equal(nothingRemoved.value, 0);
  assert.equal(metric("silence_removal_accuracy", { edit: null }).value, null);
  assert.deepEqual(
    metric("silence_removal_accuracy", { silence: { available: false, reason: "No labels." } }),
    notAvailable("No labels."),
  );
});

test("caption errors divide by the reference words and may exceed one", () => {
  assert.equal(metric("caption_wer").value, 0.25);
  const scores = { ...finished().captions.scores, insertions: 20 };
  assert.equal(
    metric("caption_wer", { captions: { available: true, basis: "test", scores } }).value,
    2.75,
  );
  // METRICS.md: no reference words gives no score, plus the insertion count.
  const empty = metric("caption_wer", {
    captions: {
      available: true,
      basis: "test",
      scores: { ...scores, referenceWords: 0, insertions: 3 },
    },
  });
  assert.equal(empty.value, null);
  assert.equal(empty.diagnostics.insertions, 3);
});

test("caption sync is the median start error of matched words", () => {
  const { value, diagnostics } = metric("caption_sync_error");
  assert.equal(value, 35);
  assert.equal(diagnostics.p95StartErrorMs, 900);
  assert.equal(diagnostics.medianEndErrorMs, 2);
  assert.equal(diagnostics.coverage, 0.75);
  const scores = {
    ...finished().captions.scores,
    matchedWords: 0,
    startErrorsUs: [],
    endErrorsUs: [],
  };
  const unmatched = metric("caption_sync_error", {
    captions: { available: true, basis: "test", scores },
  });
  assert.equal(unmatched.status, "NOT_AVAILABLE");
  assert.match(unmatched.reason, /No caption word matches/);
  for (const id of ["caption_wer", "caption_sync_error"]) {
    assert.deepEqual(
      metric(id, { captions: { available: false, reason: "No captions." } }),
      notAvailable("No captions."),
    );
    assert.equal(metric(id, { edit: null }).value, null);
  }
});

test("medians and percentiles of integer microseconds", () => {
  assert.equal(medianMs([]), null);
  assert.equal(medianMs([3000, 1000, 2000]), 2);
  assert.equal(medianMs([1000, 2000]), 1.5);
  assert.equal(p95Ms([]), null);
  assert.equal(p95Ms([5000]), 5);
  assert.equal(p95Ms(Array.from({ length: 100 }, (_, i) => (i + 1) * 1000)), 95);
});

test("content retention is the share of required time that is still played", () => {
  const { value, diagnostics } = metric("content_retention");
  assert.equal(value, 0.75);
  assert.deepEqual(diagnostics.lost, [span(4_000_000, 5_000_000)]);
  assert.deepEqual(
    metric("content_retention", { requiredContent: { available: false, reason: "No spans." } }),
    notAvailable("No spans."),
  );
  assert.equal(metric("content_retention", { edit: null }).value, null);
});

test("retained and removed ranges come from the clips, in source time and exactly", () => {
  const start = 9007199254740993n,
    clip = (kind, sourceId, from, to) => ({
      kind,
      sourceId,
      inPoint: String(start + from),
      outPoint: String(start + to),
    }),
    snapshot = {
      tracks: [
        { clips: [clip("video", "a", 5n, 9n), clip("video", "a", 0n, 3n)] },
        { clips: [clip("audio", "a", 3n, 5n), clip("video", "b", 0n, 9n)] },
      ],
    },
    retained = retainedRanges(snapshot, "a");
  assert.deepEqual(retained, [span(start, start + 3n), span(start + 5n, start + 9n)]);
  assert.deepEqual(removedRanges(span(start, start + 9n), retained), [
    span(start + 3n, start + 5n),
  ]);
});

test("pooling adds numerators and denominators instead of averaging the videos", () => {
  const item = (change) => ({ metrics: measureAll(finished(change)) }),
    scores = finished().captions.scores,
    totals = poolAll([
      item(),
      item({
        language: "ar",
        targetDurationUs: "2000000",
        render: { attempted: true, succeeded: false, backend: "ffmpeg", reason: "x" },
        requiredContent: { available: true, spans: [span(4_000_000, 5_000_000)] },
        silence: { available: false, reason: "No labels." },
        captions: { available: true, basis: "test", scores: { ...scores, referenceWords: 2 } },
      }),
    ]),
    only = (id) => totals[id].groups.map(({ group, value }) => [group, value]);
  assert.deepEqual(only("render_success_rate"), [[null, 0.5]]);
  assert.deepEqual(only("duration_accuracy"), [[null, 1]]);
  assert.equal(totals.duration_accuracy.measuredVideos, 1);
  assert.equal(totals.duration_accuracy.videos, 2);
  assert.deepEqual(only("silence_removal_accuracy"), [[null, 0.5]]);
  // 3 of 5 seconds. The mean of the two videos would be 0.375.
  assert.deepEqual(only("content_retention"), [[null, 0.6]]);
  // Languages are never mixed.
  assert.deepEqual(only("caption_wer"), [
    ["ar", 1],
    ["en", 0.25],
  ]);
  assert.deepEqual(only("caption_sync_error"), [
    ["ar", 35],
    ["en", 35],
  ]);
  assert.deepEqual(poolAll([{ metrics: measureAll(finished({ edit: null })) }]).caption_wer, {
    measuredVideos: 0,
    videos: 1,
    groups: [],
  });
});

const measured = (value) => ({ status: "MEASURED", value });
test("a change is flagged only in the bad direction and only above the limit", () => {
  const status = (now, before, direction, limit) =>
    compareMetric(measured(now), measured(before), { direction }, limit).status;
  assert.equal(status(0.85, 0.9, "maximize", 0.05), "OK");
  assert.equal(status(0.849, 0.9, "maximize", 0.05), "REGRESSION");
  assert.equal(status(1, 0.5, "maximize", 0.05), "OK");
  assert.equal(status(0.14, 0.1, "minimize", 0.03), "REGRESSION");
  assert.equal(status(0.05, 0.1, "minimize", 0.03), "OK");
  assert.equal(status(0, 1, "maximize", 0), "REGRESSION");
  assert.equal(status(1, 1, "maximize", 0), "OK");
});
test("a metric that stops being measured is flagged, a new one is not", () => {
  const missing = notAvailable("x"),
    definition = { direction: "maximize" };
  assert.deepEqual(compareMetric(missing, measured(0.4), definition, 0), {
    status: "LOST",
    baseline: 0.4,
  });
  assert.equal(compareMetric(measured(1), missing, definition, 0).status, "NEW");
  assert.equal(compareMetric(missing, missing, definition, 0).status, "NOT_AVAILABLE");
});

function sampleReport(change = {}) {
  const items = ["video-one", "video-two"].map((id) => ({
    id,
    title: "A title",
    attribution: "Someone",
    category: "tutorial",
    language: "en",
    window: scope,
    request: "Cut it",
    identitySha256: "a".repeat(64),
    status: "COMPLETED",
    detail: null,
    edit: { goals: ["Cut"], steps: [{ tool: "editing.trim-video" }], ...finished().edit },
    metrics: measureAll(finished()),
  }));
  const report = {
    generatedAt: "2026-01-01T00:00:00.000Z",
    commit: { sha: "c".repeat(40), dirty: false },
    suite: { id: "sample-suite", version: "1.2.3", description: "Sample" },
    dataset: { version: "evaluation-dataset-v1", sha256: "d".repeat(64) },
    planner: {
      kind: "fixture",
      modelId: "fixture-planner",
      modelVersion: "sample-suite/1.2.3",
      evidence: "synthetic_replay",
      description: "Fixed plans.",
    },
    prompt: { id: "agent-plan", version: "4.5.6", templateHash: "e".repeat(64) },
    environment: { node: "v22", ffmpeg: "6.1", renderVersion: "f".repeat(64) },
    thresholds,
    baseline: null,
    definitions,
    items,
    ...change,
  };
  return withComparison(report, null);
}
function withComparison(report, baseline) {
  return {
    ...report,
    baseline: baseline && { modelId: baseline.planner.modelId, ...baseline.createdFrom },
    totals: poolAll(report.items),
    ...compareRun(report.items, baseline, report.definitions, report.thresholds),
  };
}

test("a run is compared with its own baseline, video by video", () => {
  const before = sampleReport(),
    baseline = checkDocument("baseline", baselineFrom(before)),
    same = withComparison(before, baseline);
  assert.deepEqual(same.flags, []);
  assert.deepEqual(attention(same), []);

  const worse = clone(before);
  worse.items[1].metrics.caption_wer.value += 0.03;
  worse.items[1].metrics.content_retention = notAvailable("gone");
  const flagged = withComparison(worse, baseline);
  assert.deepEqual(
    flagged.flags.map(({ itemId, metricId, status }) => [itemId, metricId, status]),
    [
      ["video-two", "caption_wer", "REGRESSION"],
      ["video-two", "content_retention", "LOST"],
    ],
  );
  assert.deepEqual(attention(flagged), ["2 metric regression(s) flagged"]);
  const page = renderReport(flagged);
  assert.match(page, /2 regression\(s\) above the threshold/);
  assert.match(page, /0\.2800 \(flagged\)/);

  const changed = clone(worse);
  changed.items[1].identitySha256 = "b".repeat(64);
  const incomparable = withComparison(changed, baseline);
  assert.deepEqual(incomparable.flags, []);
  assert.equal(incomparable.comparison["video-two"].caption_wer.status, "NOT_COMPARABLE");
  assert.match(renderReport(incomparable), /Not compared, because.*\s+video-two/);

  const shorter = clone(before);
  shorter.items.pop();
  const missing = withComparison(shorter, baseline);
  assert.deepEqual(missing.missingItems, ["video-two"]);
  assert.equal(attention(missing).length, 1);
});

test("the report lists every metric per video with commit, model and prompt versions", () => {
  const page = renderReport(sampleReport());
  for (const text of [
    "c".repeat(40),
    "fixture-planner, version sample-suite/1.2.3 (synthetic_replay)",
    "agent-plan, version 4.5.6",
    "sample-suite, version 1.2.3",
    "No language model ran.",
    "No baseline is stored",
  ])
    assert.ok(page.includes(text), text);
  for (const id of ["video-one", "video-two"]) {
    const section = page.split(`id="video-${id}"`)[1].split("</section>")[0];
    for (const { name } of definitions) assert.ok(section.includes(name), `${id} ${name}`);
  }
  const live = sampleReport();
  live.planner.kind = "live";
  assert.doesNotMatch(renderReport(live), /No language model ran/);
  assert.match(renderReport(live), /A live model proposed these edits/);
});

test("a missing value is shown as NOT_AVAILABLE with its reason", () => {
  assert.equal(formatValue(null, "ratio"), "NOT_AVAILABLE");
  assert.equal(formatValue(0, "ratio"), "0.0000");
  assert.equal(formatValue(12.34, "milliseconds"), "12.3 ms");
  const report = sampleReport();
  report.items[0].metrics.content_retention = notAvailable("No human spans.");
  const page = renderReport(withComparison(report, null));
  assert.match(page, /NOT_AVAILABLE/);
  assert.match(page, /No human spans\./);
});

test("text from the dataset or a model cannot become markup", () => {
  assert.equal(
    escapeHtml(`<a href="x" id='y'>&`),
    "&lt;a href=&quot;x&quot; id=&#39;y&#39;&gt;&amp;",
  );
  assert.equal(escapeHtml("a‮b⁦c"), "a�b�c");
  const hostile = `"'><script>alert(1)</script><img src=https://evil.example/x onerror=alert(1)>`,
    report = sampleReport({
      suite: { id: "sample-suite", version: "1.2.3", description: hostile },
    });
  Object.assign(report.planner, {
    modelId: hostile,
    modelVersion: hostile,
    description: hostile,
  });
  Object.assign(report.items[0], {
    title: hostile,
    attribution: hostile,
    request: hostile,
    category: hostile,
    language: hostile,
    status: "PLANNING_STOPPED",
    detail: hostile,
  });
  report.items[0].edit.goals = [hostile];
  report.items[0].edit.steps = [{ tool: hostile }];
  report.items[0].metrics.caption_wer = notAvailable(hostile, { language: hostile });
  const page = renderReport(report);
  assert.ok(page.split("&lt;script&gt;").length > 10);
  assert.doesNotMatch(page, /<(script|img|iframe|link|object|svg)\b/i);
  // Escaped text may contain the words, but no tag may carry the attribute.
  assert.doesNotMatch(page, /<[^>]*\s(on\w+|src)=/i);
  for (const [, target] of page.matchAll(/href="([^"]*)"/g)) assert.match(target, /^#video-/);
  // A browser drops the style when its exact bytes do not match the policy.
  const [, style] = /<style>([^]*)<\/style>/.exec(page),
    hash = createHash("sha256").update(style).digest("base64");
  assert.ok(page.includes(`default-src 'none'; style-src 'sha256-${hash}'`));
});

const committedSuites = readdirSync(resolve(harnessRoot, "suites")).map((name) =>
  name.replace(/\.json$/, ""),
);
test("every committed suite is valid and has a current baseline for the fixture planner", () => {
  assert.deepEqual(committedSuites, ["nightly-dataset", "synthetic-fixtures"]);
  for (const name of committedSuites) {
    const { suite } = loadSuite(name),
      baseline = loadBaseline(suite.id, "fixture");
    assert.ok(baseline, `${name} has no baseline`);
    assert.deepEqual(Object.keys(baseline.items).sort(), suite.items.map((i) => i.id).sort());
    for (const item of suite.items) {
      const stored = baseline.items[item.id],
        source = resolveSource(item, dataset, null);
      // A stale identity would make the nightly comparison silently empty.
      assert.equal(
        stored.identitySha256,
        itemIdentity(suite, item, source, "fixture"),
        `${item.id}: update the baseline (docs/evaluation/harness.md)`,
      );
      assert.deepEqual(Object.keys(stored.metrics).sort(), METRICS.map((m) => m.id).sort());
    }
  }
  assert.equal(loadBaseline("nightly-dataset", "live"), null);
});
test("the nightly suite is six dataset videos and scores silence on approved labels", () => {
  const { suite } = loadSuite("nightly-dataset"),
    sources = suite.items.map((item) => resolveSource(item, dataset, "/data"));
  assert.equal(new Set(sources.map((s) => s.sha256)).size, 6);
  assert.ok(sources.every((s) => s.kind === "dataset"));
  const scored = suite.items.filter(
    (item, i) => silenceReference(item, sources[i], dataset).available,
  );
  assert.deepEqual(
    scored.map((i) => i.id),
    ["commons-28956463", "commons-82236797"],
  );
});

test("suites, thresholds and baselines are checked before anything runs", (t) => {
  const directory = temporary(t),
    { suite } = loadSuite("synthetic-fixtures"),
    write = (change) => {
      const value = clone(suite),
        file = resolve(directory, "suite.json");
      change(value);
      writeFileSync(file, JSON.stringify(value));
      return () => loadSuite(file);
    };
  assert.equal(write(() => {})().suite.id, suite.id);
  assert.throws(
    write((s) => (s.items[1].id = s.items[0].id)),
    /duplicate item/,
  );
  assert.throws(
    write((s) => (s.items[0].scenario = "other")),
    /unknown scenario/,
  );
  assert.throws(
    write((s) => (s.items[0].fixturePlan = "other")),
    /unknown fixture plan/,
  );
  assert.throws(
    write((s) => (s.items[0].window = span(5, 5))),
    /empty window/,
  );
  assert.throws(
    write((s) => (s.items[0].id = "../escape")),
    /Invalid suite/,
  );
  assert.throws(
    write((s) => (s.surprise = true)),
    /Invalid suite/,
  );
  assert.throws(
    write((s) => (s.items[1].source = { kind: "dataset", id: "commons-7740925" })),
    /only a synthetic clip/,
  );
  const long = clone(suite.items[0]);
  long.window.endUs = "9000000";
  assert.throws(() => resolveSource(long, dataset, null), /window ends after the video/);

  const file = resolve(directory, "thresholds.json"),
    limits = (change) => {
      const value = clone(thresholds);
      change(value.metrics);
      writeFileSync(file, JSON.stringify(value));
      return () => loadThresholds(file);
    };
  assert.throws(
    limits((m) => delete m.caption_wer),
    /No threshold for metric caption_wer/,
  );
  assert.throws(
    limits((m) => (m.other = m.caption_wer)),
    /unknown metric other/,
  );
  assert.throws(
    limits((m) => (m.caption_wer.maxRegression = -1)),
    /Invalid thresholds/,
  );

  const stored = resolve(directory, "baseline.json");
  writeFileSync(stored, JSON.stringify(baselineFrom(sampleReport())));
  assert.ok(loadBaseline("sample-suite", "fixture", stored));
  assert.throws(() => loadBaseline("sample-suite", "live", stored), /another suite or planner/);
});

test("required content counts only with a current approval by a person", (t) => {
  const directory = temporary(t),
    entry = dataset.manifest.sources.find((s) => s.id === "commons-7740925"),
    source = resolveSource(
      loadSuite("nightly-dataset").suite.items.find((i) => i.id === entry.id),
      dataset,
      null,
    ),
    document = {
      type: "required_content",
      sourceId: source.id,
      sourceSha256: source.sha256,
      datasetVersion: dataset.manifest.datasetVersion,
      createdBy: "human",
      spans: [{ ...span(0, 1_000_000), rationale: "The key statement" }],
    },
    read = (change = () => {}, approve = true) => {
      const value = clone(document);
      change(value);
      value.review = {
        status: "approved",
        evidence: {
          humanAttestation: approve,
          decision: "approved",
          reviewedAt: "2026-01-01T00:00:00Z",
          reviewedContentSha256: contentSha256(value),
        },
      };
      writeFileSync(resolve(directory, `${source.id}.json`), JSON.stringify(value));
      return requiredContent(source, dataset, Date.parse("2026-06-01T00:00:00Z"), directory);
    };
  assert.equal(
    requiredContent(source, dataset, Date.now(), directory).reason,
    "No human-approved required-content spans exist for this video.",
  );
  assert.deepEqual(read().spans, document.spans);
  const refused = /needs current approved human-selected spans/;
  assert.throws(() => read((d) => (d.createdBy = "machine_generated")), refused);
  assert.throws(() => read((d) => (d.sourceSha256 = "0".repeat(64))), refused);
  assert.throws(() => read((d) => (d.spans[0].rationale = " ")), refused);
  assert.throws(() => read((d) => (d.spans[0].endUs = "99999999999")), refused);
  assert.throws(() => read(undefined, false), refused);
  read();
  const file = resolve(directory, `${source.id}.json`),
    edited = JSON.parse(readFileSync(file, "utf8"));
  edited.spans[0].endUs = "2000000";
  writeFileSync(file, JSON.stringify(edited));
  assert.throws(() => requiredContent(source, dataset, Date.now(), directory), refused);
});

const caption = (sourceId, words) => ({
  captionsV1: [{ assetId: sourceId, blocks: words.map((word) => ({ lines: [[word]] })) }],
});
test("captions are scored against the approved words of the video", async () => {
  const { suite } = loadSuite("nightly-dataset"),
    item = suite.items.find((i) => i.id === "commons-28956463"),
    source = resolveSource(item, dataset, null),
    { gold } = wordReference(item, source, dataset).scoped([]),
    late = gold.map((w) => ({
      ...w,
      startUs: String(BigInt(w.startUs) + (BigInt(w.endUs) - BigInt(w.startUs)) / 4n),
    }));
  assert.ok(gold.length > 50);
  const exact = await captionReference(caption("s", gold), "s", item, source, dataset),
    shifted = await captionReference(caption("s", late.slice(1)), "s", item, source, dataset);
  assert.equal(exact.scores.wer, 0);
  assert.equal(medianMs(exact.scores.startErrorsUs), 0);
  assert.match(exact.basis, /^owner_approved_generated \(/);
  assert.equal(shifted.scores.deletions, 1);
  assert.ok(medianMs(shifted.scores.startErrorsUs) > 0);

  const none = await captionReference({ captionsV1: [] }, "s", item, source, dataset);
  assert.equal(none.available, false);
  assert.match(none.reason, /has no captions/);
  const unlabelled = suite.items.find((i) => i.id === "commons-7740925"),
    without = await captionReference(
      caption("s", gold),
      "s",
      unlabelled,
      resolveSource(unlabelled, dataset, null),
      dataset,
    );
  assert.match(without.reason, /no approved word reference/);
  // A window that covers only part of the labels would score cut time as an error.
  const partial = { ...item, window: span(40_000_000, 90_000_000) };
  assert.match(wordReference(partial, source, dataset).reason, /does not cover/);
});

const LIVE = Object.freeze({
  EVALUATION_PLANNER: "live",
  EVALUATION_LLM_PROVIDER: "openai-compatible",
  EVALUATION_LLM_ENDPOINT: "https://llm.example/v1/chat/completions",
  EVALUATION_LLM_ALLOWED_ADDRESSES: "203.0.113.10",
  EVALUATION_LLM_API_KEY: "not-a-real-key",
  EVALUATION_LLM_MODEL_ID: "some-model",
  EVALUATION_LLM_MODEL_VERSION: "2026-01-01",
  EVALUATION_LLM_CONTEXT_WINDOW: "128000",
  EVALUATION_LLM_MAX_OUTPUT_TOKENS: "4096",
  EVALUATION_LLM_PRICING_VERSION: "v1",
  EVALUATION_LLM_INPUT_MICROS_PER_MILLION_TOKENS: "1000000",
  EVALUATION_LLM_OUTPUT_MICROS_PER_MILLION_TOKENS: "2000000",
  EVALUATION_LLM_BUDGET_TOKENS: "1000000",
  EVALUATION_LLM_BUDGET_COST_MICROS: "1000000",
});
test("the fixture planner is the default, and a live one needs its whole configuration", () => {
  const { suite } = loadSuite("synthetic-fixtures");
  for (const env of [{}, { EVALUATION_PLANNER: "" }, { EVALUATION_LLM_API_KEY: "x" }]) {
    const { info } = createPlanner(env, suite);
    assert.equal(info.kind, "fixture");
    assert.equal(info.evidence, "synthetic_replay");
  }
  assert.throws(() => createPlanner({ EVALUATION_PLANNER: "gpt" }, suite), /fixture or live/);

  const env = { ...LIVE },
    { info } = createPlanner(env, suite);
  assert.equal(info.kind, "live");
  assert.equal(info.modelId, "some-model");
  assert.equal(info.evidence, "operator_declared_unqualified");
  assert.equal(env.EVALUATION_LLM_API_KEY, undefined);
  assert.equal(JSON.stringify(info).includes(LIVE.EVALUATION_LLM_API_KEY), false);

  for (const name of Object.keys(LIVE).filter((n) => n !== "EVALUATION_PLANNER"))
    assert.throws(
      () => createPlanner({ ...LIVE, [name]: " " }, suite),
      (error) =>
        error.message.includes(name) && !error.message.includes(LIVE.EVALUATION_LLM_API_KEY),
      name,
    );
  assert.throws(
    () => createPlanner({ ...LIVE, EVALUATION_LLM_ENDPOINT: "http://llm.example/v1" }, suite),
    (error) => /refused/.test(error.message) && !error.message.includes("not-a-real-key"),
  );
});

test("a planner that proposes an invalid plan is stopped and never edits the video", async () => {
  const { suite } = loadSuite("synthetic-fixtures"),
    item = suite.items[0],
    source = resolveSource(item, dataset, null),
    fixture = createPlanner({}, suite),
    run = async (planner, change = {}) => {
      const events = [],
        result = await runAgent({
          suite,
          item: { ...item, ...change },
          source,
          planner,
          prompts: packagedPrompts(),
          audit: (kind, detail) => events.push({ kind, ...detail }),
        });
      return { ...result, kinds: events.map((e) => e.kind) };
    },
    corrupted = (change) => ({
      ...fixture,
      structured: async (...args) => {
        const reply = clone(await fixture.structured(...args));
        change(reply);
        return reply;
      },
    });
  assert.equal(initialTimeline(suite, item, source).toSnapshot().tracks[0].clips.length, 1);
  const good = await run(fixture);
  assert.equal(good.stop, undefined);
  assert.equal(good.kinds.filter((k) => k === "command_applied").length, 3);

  const invalid = await run(corrupted((r) => (r.structured.steps[0].endUs = "1")));
  assert.equal(invalid.stop, "ITERATION_BUDGET");
  assert.equal(invalid.kinds.filter((k) => k === "plan_rejected").length, 3);
  assert.equal(invalid.kinds.includes("command_applied"), false);

  // A reply that claims to come from another model is refused.
  const other = await run(corrupted((r) => (r.receipt.modelId = "another-model")));
  assert.equal(other.stop, "PROVIDER_INVALID_RESPONSE");
  assert.equal(
    (await run(fixture, { targetDurationUs: "1000000" })).stop,
    "CAPABILITY_UNAVAILABLE",
  );
});

test("a video that is not there is reported, not skipped and not scored", async (t) => {
  const { suite, sha256 } = loadSuite("nightly-dataset"),
    directory = temporary(t),
    root = resolve(directory, "videos"),
    out = resolve(directory, "out");
  mkdirSync(root);
  writeFileSync(resolve(root, "commons-7740925.webm"), "other bytes");
  const report = await runSuite({
    suite,
    suiteSha256: sha256,
    dataset,
    planner: createPlanner({}, suite),
    thresholds,
    baseline: loadBaseline(suite.id, "fixture"),
    root,
    out,
    commit: { sha: "0".repeat(40), dirty: false },
  });
  assert.ok(report.items.every((i) => i.status === "SOURCE_UNAVAILABLE"));
  assert.match(
    report.items.find((i) => i.id === "commons-7740925").detail,
    /differ from the pinned/,
  );
  assert.ok(
    report.items.every((i) => Object.values(i.metrics).every((m) => m.value === null && m.reason)),
  );
  // Every metric the baseline had is LOST, so the run cannot look healthy.
  assert.ok(report.flags.length > 0 && report.flags.every((f) => f.status === "LOST"));
  assert.match(attention(report).join(), /6 video\(s\) did not complete/);
  assert.ok(existsSync(resolve(out, "report.html")));
});

const cli = (args, env = {}) =>
  spawnSync(process.execPath, ["tools/evaluation/harness/cli.mjs", ...args], {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: { ...process.env, EVALUATION_PLANNER: "", ...env },
  });
test("the CLI edits, renders and scores the synthetic clips", (t) => {
  const out = resolve(temporary(t), "run"),
    result = cli(["run", "--suite", "synthetic-fixtures", "--out", out]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^Planner: fixture/);
  const report = JSON.parse(readFileSync(resolve(out, "metrics.json"), "utf8"));
  assert.match(report.commit.sha, /^[0-9a-f]{40}$/);
  assert.equal(report.planner.kind, "fixture");
  assert.equal(report.prompt.id, "agent-plan-conservative");
  assert.equal(report.items.length, 5);
  for (const item of report.items) {
    assert.equal(item.status, "COMPLETED");
    assert.equal(item.metrics.render_success_rate.value, 1);
    assert.ok(item.metrics.duration_accuracy.value > 0.99);
    assert.equal(item.metrics.content_retention.status, "NOT_AVAILABLE");
    const audit = JSON.parse(readFileSync(resolve(out, "items", item.id, "audit.json"), "utf8")),
      kinds = audit.events.map((e) => e.kind);
    for (const kind of ["context_built", "model_replied", "plan_accepted", "render_finished"])
      assert.ok(kinds.includes(kind), `${item.id} ${kind}`);
    assert.deepEqual(readdirSync(resolve(out, "items", item.id)).sort(), [
      "audit.json",
      "output.mp4",
      "timeline.json",
    ]);
  }
  const silence = report.items.find((i) => i.id === "silence-gaps");
  assert.equal(silence.metrics.silence_removal_accuracy.value, 1);
  assert.match(readFileSync(resolve(out, "report.html"), "utf8"), /No language model ran\./);

  const again = cli(["run", "--suite", "synthetic-fixtures", "--out", out]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /EEXIST/);
});
test("the CLI refuses bad usage and unusable baselines", (t) => {
  const directory = temporary(t),
    from = resolve(directory, "metrics.json"),
    baseline = (report) => {
      writeFileSync(from, JSON.stringify(report));
      return cli(["baseline", "--from", from, "--out", resolve(directory, "baseline.json")]);
    };
  for (const args of [[], ["other"], ["run"], ["baseline"]]) {
    const result = cli(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Usage:/);
  }
  const live = cli(["run", "--suite", "synthetic-fixtures"], { EVALUATION_PLANNER: "live" });
  assert.equal(live.status, 1);
  assert.match(live.stderr, /needs EVALUATION_LLM_PROVIDER/);

  const report = sampleReport();
  assert.equal(baseline(report).status, 0);
  assert.ok(loadBaseline("sample-suite", "fixture", resolve(directory, "baseline.json")));
  assert.match(
    baseline({ ...report, commit: { ...report.commit, dirty: true } }).stderr,
    /uncommitted/,
  );
  report.items[0].status = "RENDER_FAILED";
  assert.match(baseline(report).stderr, /video-one did not complete/);
  assert.equal(existsSync(baselinePath("sample-suite", "fixture")), false);
});

test("the Python word scorer and downloader pass their own tests", () => {
  for (const pattern of ["test_word_scores.py", "test_obtain.py"]) {
    const result = spawnSync(
      "python3",
      ["-B", "-m", "unittest", "discover", "-s", "tools/evaluation", "-p", pattern],
      { cwd: repositoryRoot, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Ran [1-9]/);
  }
});

test("the nightly workflow is unprivileged, pinned and downloads the videos of its suite", () => {
  const workflow = readFileSync(
    resolve(repositoryRoot, ".github/workflows/evaluation-nightly.yml"),
    "utf8",
  );
  assert.match(workflow, /^on:\n {2}schedule:\n {4}- cron: "[^"]+"\n {2}workflow_dispatch:\n\n/m);
  assert.match(workflow, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal(workflow.match(/permissions:/g).length, 1);
  assert.doesNotMatch(workflow, /secrets\.|vars\.|: write|environment:/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /EVALUATION_PLANNER: fixture/);
  for (const [, action] of workflow.matchAll(/uses: (\S+)/g))
    assert.match(action, /^[\w-]+\/[\w/-]+@[0-9a-f]{40}$/);
  for (const line of workflow.split("\n").filter((l) => l.includes("${{")))
    assert.match(line, /^\s*(group|if|key): /);
  assert.deepEqual(
    [...workflow.matchAll(/--source (\S+)/g)].map((m) => m[1]).sort(),
    loadSuite("nightly-dataset")
      .suite.items.map((i) => i.source.id)
      .sort(),
  );
});
