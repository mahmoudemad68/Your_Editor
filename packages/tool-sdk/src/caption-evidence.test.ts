import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMediaAnalysis } from "@editagent/schemas";
import { PostgresCaptionEvidence } from "./infrastructure/caption-evidence.js";
import { storedAnalysis, type StoredAnalysisRow } from "./infrastructure/stored-analysis.js";
import {
  ToolError,
  analysisDocumentHash,
  analysisEvidenceHash,
  contentHash,
} from "./validation.js";
import { ids, recordedAnalysis as recorded, textSha256 as textSha } from "./test-support.js";

const LIMIT = 1_048_576,
  SECONDS = 1800,
  sourceSha = "a".repeat(64),
  durationUs = String(SECONDS * 1_000_000);
const size = (document: unknown) => Buffer.byteLength(JSON.stringify(document));
const failsWith = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;

/** Two words a second, with the given number of energy points and extra letters in segment text. */
function analysis(energyPoints: number, letters = 0) {
  const absent = { status: "not_available" },
    provenance = {
      analyzer: "constructed-fixture",
      analyzerVersion: "1",
      sourceSha256: sourceSha,
      configurationSha256: "b".repeat(64),
    };
  let left = letters;
  const segments = Array.from({ length: SECONDS / 4 }, (_, s) => {
    const words = Array.from({ length: 8 }, (_, w) => ({
        text: w % 2 ? "word" : "كلمة",
        startUs: String(s * 4_000_000 + w * 500_000),
        endUs: String(s * 4_000_000 + w * 500_000 + 400_000),
      })),
      padding = Math.min(left, 16_000);
    left -= padding;
    return {
      id: `s${s}`,
      text: "-" + "a".repeat(padding),
      startUs: words[0]!.startUs,
      endUs: words.at(-1)!.endUs,
      words,
    };
  });
  return parseMediaAnalysis({
    schemaVersion: "1.2.0",
    mediaAssetId: ids.tool,
    source: { sha256: sourceSha, durationUs },
    provenance: { producer: "constructed-fixture", producerVersion: "1" },
    sections: {
      metadata: absent,
      transcript: {
        status: "completed",
        data: { language: "en", segments },
        provenance: {
          ...provenance,
          model: { name: "faster-whisper-small", version: "1", sha256: "c".repeat(64) },
        },
      },
      audio: {
        status: "completed",
        data: {
          energyCurve: Array.from({ length: energyPoints }, (_, i) => ({
            atUs: String(i * 50_000),
            rmsDbfs: -20 - (i % 7) / 3,
          })),
        },
        provenance,
      },
      scenes: absent,
      faces: absent,
      objects: absent,
    },
  });
}
const unrecorded = (document: unknown): StoredAnalysisRow => ({
  document: JSON.stringify(document),
  document_sha256: null,
  document_text_sha256: null,
});
const reader = (row: StoredAnalysisRow) =>
  new PostgresCaptionEvidence({
    query: async (_sql: string, values: unknown[]) => ({
      rows: [null, sourceSha].includes(values[2] as string | null)
        ? [{ ...row, source_sha256: sourceSha, duration: durationUs }]
        : [],
    }),
  } as unknown as ConstructorParameters<typeof PostgresCaptionEvidence>[0]);
const readRow = (row: StoredAnalysisRow, documentSha: string, sha = sourceSha) =>
  reader(row).read(ids.project, ids.tool, sha, documentSha, new AbortController().signal);
const read = (document: unknown, documentSha: string, sha = sourceSha) =>
  readRow(recorded(document), documentSha, sha);

test("the evidence of a 30 minute analysis is read, and only for its exact pin", async () => {
  const document = analysis(36_000),
    pin = analysisDocumentHash(document);
  // Without this the test would not cover the limit that it is about.
  assert.ok(size(document) > 1.5 * LIMIT, String(size(document)));
  assert.throws(() => contentHash(document), failsWith("invalid_json"));
  const evidence = await read(document, pin);
  assert.equal(evidence.durationUs, durationUs);
  assert.equal(evidence.words.length, 3600);

  // Only the last measurement or the last word differs, far beyond the first MiB.
  const quieter = structuredClone(document),
    reworded = structuredClone(document),
    { audio } = quieter.sections,
    { transcript } = reworded.sections;
  assert.ok(audio.status === "completed" && transcript.status === "completed");
  audio.data.energyCurve!.at(-1)!.rmsDbfs -= 0.01;
  transcript.data.segments.at(-1)!.words.at(-1)!.text = "other";
  for (const changed of [quieter, reworded]) {
    await assert.rejects(read(changed, pin), failsWith("invalid_subject"));
    // The stored bytes changed and the recorded hashes did not: they vouch for nothing.
    const tampered = { ...recorded(document), document: JSON.stringify(changed) };
    await assert.rejects(readRow(tampered, pin), failsWith("invalid_subject"));
    assert.equal(storedAnalysis(tampered).sha256, analysisDocumentHash(changed));
  }
  await assert.rejects(read(document, "e".repeat(64)), failsWith("invalid_subject"));
  await assert.rejects(read(document, pin, "e".repeat(64)), failsWith("invalid_subject"));
});

test("the pin covers every section except scenes, faces and objects", async () => {
  const document = analysis(10),
    pin = analysisDocumentHash(document);
  // A document without those sections keeps the pin that captions and timelines already hold.
  assert.equal(analysisEvidenceHash(document), pin);
  const provenance = document.provenance;
  for (const name of ["scenes", "faces", "objects"] as const) {
    const changed = structuredClone(document) as { sections: Record<string, unknown> };
    changed.sections[name] = {
      status: "failed",
      failure: { code: "internal", reason: "Analysis failed.", retryable: true },
    };
    assert.notEqual(analysisDocumentHash(changed), pin);
    assert.equal(analysisEvidenceHash(changed), pin, name);
  }
  const faces = structuredClone(document) as { sections: Record<string, unknown> };
  faces.sections["faces"] = {
    status: "failed",
    failure: { code: "internal", reason: "Analysis failed.", retryable: true },
  };
  assert.equal((await read(faces, pin)).words.length, 3600);
  for (const changed of [
    { ...document, sections: { ...document.sections, metadata: { status: "failed" } } },
    { ...document, sections: { ...document.sections, transcript: { status: "not_available" } } },
    { ...document, sections: { ...document.sections, audio: { status: "not_available" } } },
    { ...document, sections: { ...document.sections, other: {} } },
    { ...document, source: { ...document.source, durationUs: "1" } },
    { ...document, provenance: { ...provenance, producerVersion: "2" } },
  ])
    assert.notEqual(analysisEvidenceHash(changed), pin);
  // Input of another shape is hashed as it is.
  for (const value of [null, [], "x", { sections: null }])
    assert.equal(analysisEvidenceHash(value), analysisDocumentHash(value));
});

test("the recorded pin is used as it is while it belongs to the bytes that were read", async () => {
  const document = analysis(10),
    row = recorded(document),
    // A value that no hash gives shows that nothing was computed.
    marked = { ...row, document_sha256: "9".repeat(64) };
  assert.deepEqual(storedAnalysis(marked), { document, sha256: "9".repeat(64) });
  const pin = analysisDocumentHash(document);
  for (const other of [
    unrecorded(document),
    { ...marked, document_text_sha256: null },
    { ...marked, document_text_sha256: textSha("other") },
    { ...marked, document: row.document + " " },
  ])
    assert.deepEqual(storedAnalysis(other), { document, sha256: pin });

  const signal = new AbortController().signal,
    current = await reader(row).current(ids.project, ids.tool, signal);
  assert.equal(current.sourceSha256, sourceSha);
  assert.equal(current.documentSha256, pin);
  // An analysis from before the migration has the same pin and stays readable.
  assert.deepEqual(
    await reader(unrecorded(document)).current(ids.project, ids.tool, signal),
    current,
  );
  assert.deepEqual(await readRow(unrecorded(document), pin), await readRow(row, pin));
});

test("a stored analysis is pinned the same way on both sides of 1 MiB", async () => {
  const base = size(analysis(8_000)),
    pins = new Set<string>();
  for (const bytes of [LIMIT - 1, LIMIT, LIMIT + 1]) {
    const document = analysis(8_000, bytes - base),
      pin = analysisDocumentHash(document);
    assert.equal(size(document), bytes);
    // Up to the limit it is the value that existing captions hold.
    if (bytes <= LIMIT) assert.equal(pin, contentHash(document));
    else assert.throws(() => contentHash(document), failsWith("invalid_json"));
    // Key order is not content: PostgreSQL returns jsonb keys in its own order.
    const stored = Object.fromEntries(Object.entries(document).reverse());
    assert.equal((await read(stored, pin)).words.length, 3600);
    pins.add(pin);
  }
  assert.equal(pins.size, 3);
});

test("the analysis pin equals contentHash for JSON values and refuses anything else", () => {
  for (const value of [
    null,
    true,
    -0,
    1.5e-7,
    'a" \u0001',
    "مَرْحَبًا 👋",
    [],
    {},
    [[1], { b: 1, a: [null], "": "" }],
  ])
    assert.equal(analysisDocumentHash(value), contentHash(value));
  for (const value of [undefined, NaN, Infinity, 1n, () => 1, { a: undefined }, [Symbol("a")]])
    assert.throws(() => analysisDocumentHash(value), failsWith("invalid_json"));
});

test("US-413: words and faces come from one document, and unmeasured faces are not no faces", async () => {
  const document = structuredClone(analysis(10)),
    signal = new AbortController().signal,
    broll = (d: unknown, documentSha = analysisEvidenceHash(d)) =>
      reader(recorded(d)).broll(ids.project, ids.tool, sourceSha, documentSha, signal);
  assert.equal((await broll(document)).faces, null);
  const { audio } = document.sections;
  assert.ok(audio.status === "completed");
  const withFaces = parseMediaAnalysis({
    ...document,
    sections: {
      ...document.sections,
      faces: {
        status: "completed",
        provenance: audio.provenance,
        data: {
          tracks: [
            {
              id: "f1",
              startUs: "0",
              endUs: "1000000",
              observations: [
                {
                  atUs: "200000",
                  boundingBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
                  confidence: 0.9,
                },
              ],
            },
          ],
        },
      },
    },
  });
  const evidence = await broll(withFaces);
  assert.deepEqual(evidence.faces, [{ atUs: 200_000n, height: 0.4, confidence: 0.9 }]);
  assert.equal(evidence.durationUs, durationUs);
  assert.deepEqual(evidence.words[1], { text: "word", startUs: 500_000n, endUs: 900_000n });
  await assert.rejects(broll(withFaces, "f".repeat(64)), failsWith("invalid_subject"));
});
