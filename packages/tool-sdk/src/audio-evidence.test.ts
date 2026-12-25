import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseMediaAnalysis } from "@editagent/schemas";
import { PostgresAudioEvidence } from "./infrastructure/audio-evidence.js";
import { PostgresCaptionEvidence } from "./infrastructure/caption-evidence.js";
import type { StoredAnalysisRow } from "./infrastructure/stored-analysis.js";
import { ids, recordedAnalysis, textSha256 } from "./test-support.js";
import { ToolError, analysisDocumentHash, contentHash } from "./validation.js";

const LIMIT = 1_048_576,
  SECONDS = 1800,
  sourceSha = "a".repeat(64),
  durationUs = String(SECONDS * 1_000_000);
const failsWith = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;

const regions = Array.from({ length: SECONDS / 2 }, (_, i) => ({
  startUs: String(i * 2_000_000),
  endUs: String(i * 2_000_000 + 1_500_000),
}));
/** Speech for 1.5 of every 2 seconds in 30 minutes, with the given number of energy points. */
function analysis(energyPoints: number) {
  const document = JSON.parse(
      readFileSync(
        path.join(__dirname, "../../schemas/fixtures/media-analysis/us202.json"),
        "utf8",
      ),
    ),
    { audio } = document.sections,
    { speech } = audio.data;
  document.mediaAssetId = ids.tool;
  document.source.durationUs = durationUs;
  Object.assign(speech.source, {
    sourceId: ids.tool,
    sourceDurationUs: durationUs,
    scopeStartUs: "0",
    scopeEndUs: durationUs,
  });
  speech.speechRegions = regions.map((region) => ({ ...region, confidence: 0.9 }));
  audio.data.energyCurve = Array.from({ length: energyPoints }, (_, i) => ({
    atUs: String(i * 50_000),
    rmsDbfs: -20 - (i % 7) / 3,
  }));
  document.sections.transcript = {
    status: "completed",
    data: {
      language: "en",
      segments: [
        {
          id: "s0",
          text: "word",
          startUs: "0",
          endUs: "400000",
          words: [{ text: "word", startUs: "0", endUs: "400000" }],
        },
      ],
    },
    provenance: {
      ...audio.provenance,
      model: { name: "faster-whisper-small", version: "1", sha256: "c".repeat(64) },
    },
  };
  return parseMediaAnalysis(document);
}
const unrecorded = (document: unknown): StoredAnalysisRow => ({
  ...recordedAnalysis(document),
  document_sha256: null,
  document_text_sha256: null,
});

/** One stored analysis. Like PostgreSQL, it gives text only for `document::text`. */
const pool = (row: StoredAnalysisRow, validated = true) =>
  ({
    query: async (sql: string, [project, asset, sha]: (string | null)[]) => ({
      rows:
        project === ids.project &&
        asset === ids.tool &&
        (sha === sourceSha || sha === null) &&
        (validated || !sql.includes("m.validation_status='validated'"))
          ? [
              {
                ...row,
                document: sql.includes("a.document::text")
                  ? row.document
                  : JSON.parse(row.document),
                source_sha256: sourceSha,
                duration: durationUs,
              },
            ]
          : [],
    }),
  }) as unknown as ConstructorParameters<typeof PostgresAudioEvidence>[0];
const signal = () => new AbortController().signal;
const speech = (
  row: StoredAnalysisRow,
  documentSha: string,
  { project = ids.project, asset = ids.tool, sha = sourceSha, validated = true } = {},
) =>
  new PostgresAudioEvidence(pool(row, validated)).speech(
    project,
    asset,
    sha,
    documentSha,
    signal(),
  );

test("the speech of a 30 minute analysis is read, and only for its exact pin", async () => {
  const document = analysis(36_000),
    row = recordedAnalysis(document),
    pin = analysisDocumentHash(document);
  // Without this the test would not cover the limit that it is about.
  assert.ok(Buffer.byteLength(row.document) > 1.5 * LIMIT, String(row.document.length));
  assert.throws(() => contentHash(document), failsWith("invalid_json"));
  assert.deepEqual(await speech(row, pin), { durationUs, regions });
  assert.deepEqual(await speech(unrecorded(document), pin), { durationUs, regions });

  // Only the last speech region differs, and the recorded hashes did not follow.
  const changed = structuredClone(document),
    { audio } = changed.sections;
  assert.ok(audio.status === "completed");
  audio.data.speech!.speechRegions.at(-1)!.endUs = durationUs;
  const tampered = { ...row, document: JSON.stringify(changed) };
  await assert.rejects(speech(tampered, pin), failsWith("invalid_subject"));
  await assert.rejects(speech(recordedAnalysis(changed), pin), failsWith("invalid_subject"));
});

test("stored speech is refused for any other pin, source, project or asset", async () => {
  const document = analysis(10),
    row = recordedAnalysis(document),
    pin = analysisDocumentHash(document),
    other = "e".repeat(64);
  assert.equal(pin, contentHash(document));
  assert.deepEqual(await speech(row, pin), { durationUs, regions });
  await assert.rejects(speech(row, other), failsWith("invalid_subject"));
  for (const subject of [
    { sha: other },
    { project: ids.owner },
    { asset: ids.caption },
    { validated: false },
  ])
    await assert.rejects(speech(row, pin, subject), failsWith("invalid_subject"));
  // A changed pin that is still recorded for these bytes no longer matches what the caller holds.
  await assert.rejects(
    speech({ ...row, document_sha256: other }, pin),
    failsWith("invalid_subject"),
  );
  // One whose text hash does not match vouches for nothing: the document itself decides.
  const unvouched = { ...row, document_sha256: other, document_text_sha256: textSha256("other") };
  await assert.rejects(speech(unvouched, other), failsWith("invalid_subject"));
  assert.deepEqual(await speech(unvouched, pin), { durationUs, regions });
});

test("speech is pinned by the value that the caption evidence reports", async () => {
  const document = analysis(36_000);
  for (const row of [
    recordedAnalysis(document),
    unrecorded(document),
    { ...recordedAnalysis(document), document_sha256: "9".repeat(64) },
  ]) {
    const { documentSha256 } = await new PostgresCaptionEvidence(pool(row)).current(
      ids.project,
      ids.tool,
      signal(),
    );
    assert.deepEqual(await speech(row, documentSha256), { durationUs, regions });
  }
});
