import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentRetention,
  contentRetentionReport,
  retainedSpans,
} from "../../tools/evaluation/highlights.mjs";
import { contentSha256, loadDataset } from "../../tools/evaluation/validate.mjs";

const r = (a, b) => ({ startUs: String(a), endUs: String(b) });

test("retention is the retained share of the required spans, as unions", () => {
  assert.deepEqual(contentRetention([r(10, 20), r(30, 50)], [r(15, 40)]), {
    requiredUs: "30",
    retainedUs: "15",
    retention: 0.5,
    lost: [r(10, 15), r(40, 50)],
  });
  // Overlapping labels, repeated output and a different output order do not change it.
  assert.equal(
    contentRetention([r(0, 10), r(5, 20)], [r(10, 20), r(0, 5), r(0, 5)]).retention,
    0.75,
  );
  assert.equal(contentRetention([r(0, 10)], [r(10, 20)]).retention, 0);
  assert.equal(contentRetention([r(0, 10)], []).retention, 0);
  assert.equal(contentRetention([r(0, 10)], [r(0, 100)]).retention, 1);
  assert.equal(contentRetention([], [r(0, 10)]).retention, null);
  const large = 9007199254740993n;
  assert.equal(
    contentRetention([r(large, large + 2n)], [r(large + 1n, large + 9n)]).retainedUs,
    "1",
  );
  for (const bad of [r(5, 5), r(6, 5), r(-1, 5), { startUs: 1, endUs: "5" }]) {
    assert.throws(() => contentRetention([bad], []));
    assert.throws(() => contentRetention([], [bad]));
  }
});

test("retained spans are the source ranges of the video clips that use the asset", () => {
  const clip = (kind, sourceId, inPoint, outPoint) => ({ kind, sourceId, inPoint, outPoint });
  const snapshot = {
    tracks: [
      { clips: [clip("video", "a", "70", "90"), clip("video", "b", "0", "5")] },
      { clips: [clip("video", "a", "10", "20"), clip("audio", "a", "0", "99")] },
    ],
  };
  assert.deepEqual(retainedSpans(snapshot, "a"), [r(70, 90), r(10, 20)]);
});

test("the dataset has no human references, so the report gives no score", () => {
  const dataset = loadDataset(),
    report = contentRetentionReport(dataset);
  assert.equal(report.status, "NO_HUMAN_REFERENCES");
  assert.equal(report.score, null);
  assert.deepEqual(report.clips, []);
  assert.equal(report.sourcesWithoutReference.length, dataset.manifest.sources.length);
  // A result alone is not a score either.
  const [source] = dataset.manifest.sources;
  const only = contentRetentionReport(
    dataset,
    [],
    [
      {
        sourceId: source.id,
        sourceSha256: source.sha256,
        createdAt: "2026-01-02T00:00:00Z",
        retained: [r(0, 10)],
      },
    ],
  );
  assert.deepEqual([only.status, only.score], ["NO_HUMAN_REFERENCES", null]);
});

/** Synthetic documents that test the report. They are not references for any dataset source. */
const dataset = {
  registry: { metrics: [{ id: "content_retention" }] },
  manifest: {
    datasetVersion: "synthetic",
    sources: ["one", "two"].map((id, n) => ({
      id,
      sha256: String(n).repeat(64),
      durationUs: "1000",
      language: "en",
    })),
  },
};
function reference(n, spans, change = {}, evidence = {}) {
  const { id, sha256 } = dataset.manifest.sources[n];
  const document = {
    type: "required_content",
    sourceId: id,
    sourceSha256: sha256,
    datasetVersion: "synthetic",
    createdBy: "human",
    spans: spans.map((s) => ({ rationale: "states the result", ...s })),
    ...change,
  };
  return {
    ...document,
    review: {
      status: "approved",
      evidence: {
        humanAttestation: true,
        decision: "approved",
        reviewedAt: "2026-01-01T00:00:00Z",
        reviewedContentSha256: contentSha256(document),
        ...evidence,
      },
    },
  };
}
const result = (n, retained, change = {}) => ({
  sourceId: dataset.manifest.sources[n].id,
  sourceSha256: dataset.manifest.sources[n].sha256,
  createdAt: "2026-01-02T00:00:00Z",
  retained,
  ...change,
});

test("with approved references the report gives each clip and the micro-average", () => {
  const report = contentRetentionReport(
    dataset,
    [reference(0, [r(0, 100)]), reference(1, [r(0, 300)])],
    [result(0, [r(0, 100)]), result(1, [r(150, 400)])],
  );
  assert.equal(report.status, "MEASURED");
  assert.deepEqual(
    report.clips.map((c) => c.retention),
    [1, 0.5],
  );
  assert.equal(report.score, 0.625);
  assert.deepEqual(report.sourcesWithoutReference, []);
  const partial = contentRetentionReport(
    dataset,
    [reference(0, [r(0, 100)]), reference(1, [r(0, 300)])],
    [result(0, [r(0, 100)])],
  );
  assert.deepEqual(
    [partial.status, partial.score, partial.missingResults],
    ["INCOMPLETE_RESULTS", null, ["two"]],
  );
});

test("a reference that is not current, human, approved and earlier than the result is refused", () => {
  const spans = [r(0, 100)],
    edit = [result(0, [r(0, 100)])];
  for (const [bad, expected] of [
    [reference(0, spans, { createdBy: "machine_generated" }), /human-selected/],
    [reference(0, spans, {}, { humanAttestation: false }), /human-selected/],
    [reference(0, spans, {}, { reviewedContentSha256: "0".repeat(64) }), /human-selected/],
    [reference(0, spans, {}, { reviewedAt: "2026-01-03T00:00:00Z" }), /before the result/],
    [reference(0, spans, { type: "edit_spec" }), /type or dataset/],
    [reference(0, spans, { datasetVersion: "other" }), /type or dataset/],
    [reference(0, spans, { sourceSha256: "f".repeat(64) }), /source bytes/],
    [reference(0, [r(0, 1001)]), /outside the source/],
    [reference(0, []), /rationale/],
    [reference(0, [{ ...r(0, 1), rationale: " " }]), /rationale/],
  ])
    assert.throws(() => contentRetentionReport(dataset, [bad], edit), expected);
  const valid = reference(0, spans);
  assert.throws(() => contentRetentionReport(dataset, [valid, valid], edit), /more than one/);
  assert.throws(
    () => contentRetentionReport(dataset, [valid], [...edit, ...edit]),
    /more than one/,
  );
  assert.throws(
    () => contentRetentionReport(dataset, [valid], [result(0, [r(0, 1001)])]),
    /outside the source/,
  );
  assert.throws(
    () => contentRetentionReport({ ...dataset, registry: { metrics: [] } }),
    /Unregistered/,
  );
});
