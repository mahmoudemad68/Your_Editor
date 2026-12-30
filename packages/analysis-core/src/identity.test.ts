import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisConfiguration, type AnalysisConfiguration } from "./configuration.js";
import { ANALYZER_RUNTIMES, analyzerIdentity, inputVariant, receiptMatches } from "./identity.js";
import { type Analyzer } from "./contracts.js";

const ANALYZERS: readonly Analyzer[] = ["transcript", "audio", "speech", "faces"];
const base = analysisConfiguration({});
const identities = (configuration: AnalysisConfiguration, change = {}) =>
  ANALYZERS.map((analyzer) =>
    analyzerIdentity(analyzer, configuration, {
      projectId: "project",
      sourceSha256: "a".repeat(64),
      durationUs: "8000000",
      variant: inputVariant(analyzer),
      inputSha256: "b".repeat(64),
      ...change,
    }),
  );
const changed = (configuration: AnalysisConfiguration, change = {}) => {
  const [before, after] = [identities(base), identities(configuration, change)];
  return ANALYZERS.filter((_, index) => before[index] !== after[index]);
};

test("an identity depends on one analyzer's own version and parameters", () => {
  assert.equal(new Set(identities(base)).size, 4);
  assert.deepEqual(changed(analysisConfiguration({})), []);
  for (const [environment, analyzer] of [
    [{ EDITAGENT_ASR_BEAM_SIZE: "4" }, "transcript"],
    [{ EDITAGENT_ASR_MODEL: "tiny" }, "transcript"],
    [{ EDITAGENT_ASR_TIMEOUT_MS: "1000" }, "transcript"],
    [{ EDITAGENT_VAD_PADDING_US: "200000" }, "speech"],
    [{ EDITAGENT_FACES_SAMPLES_PER_SECOND: "10" }, "faces"],
    [{ EDITAGENT_FACES_DEVICE: "gpu" }, "faces"],
  ] as const)
    assert.deepEqual(changed(analysisConfiguration(environment)), [analyzer]);
  for (const [field, analyzer] of [
    ["asrAlgorithm", "transcript"],
    ["modelRevision", "transcript"],
    ["fasterWhisperVersion", "transcript"],
    ["audioVersion", "audio"],
    ["vadVersion", "speech"],
    ["faces", "faces"],
  ] as const)
    assert.deepEqual(changed({ ...base, [field]: "next" } as AnalysisConfiguration), [analyzer]);
});

test("project, source, duration and derivative bytes are part of every identity", () => {
  for (const change of [
    { projectId: "other" },
    { sourceSha256: "c".repeat(64) },
    { durationUs: "8000001" },
    { inputSha256: "c".repeat(64) },
  ])
    assert.deepEqual(changed(base, change), ANALYZERS);
});

test("anything that cannot be proven before dispatch has no identity", () => {
  assert.deepEqual(identities(base, { variant: "poster" }), [null, null, null, null]);
  const { asrAlgorithm: _removed, ...legacy } = base;
  assert.equal(identities(legacy as AnalysisConfiguration)[0], null);
  assert.deepEqual(identities({} as AnalysisConfiguration), [null, null, null, null]);
  const cuda = { EDITAGENT_ASR_DEVICE: "cuda" };
  assert.equal(identities(analysisConfiguration(cuda))[0], null);
  assert.notEqual(
    identities(analysisConfiguration({ ...cuda, EDITAGENT_ASR_CPU_FALLBACK: "false" }))[0],
    null,
  );
});

test("a missing, failed or malformed receipt never matches", () => {
  for (const analyzer of ANALYZERS)
    for (const result of [null, undefined, "completed", {}, { status: "failed" }])
      assert.equal(
        receiptMatches(
          analyzer,
          base,
          {
            projectId: "project",
            sourceSha256: "a".repeat(64),
            durationUs: "1",
            variant: inputVariant(analyzer),
            inputSha256: "b".repeat(64),
          },
          { ffmpegVersion: "7" },
          { result, inferenceParameters: null },
        ),
        false,
      );
});

test("a transcript is current only when this release's disfluency rules marked it", () => {
  const pinned = ANALYZER_RUNTIMES.transcript;
  const input = {
    projectId: "project",
    sourceSha256: "a".repeat(64),
    durationUs: "8000000",
    variant: "asr",
    inputSha256: "b".repeat(64),
  };
  const matches = (data: object) =>
    receiptMatches(
      "transcript",
      base,
      input,
      { ffmpegVersion: "7" },
      {
        result: {
          status: "completed",
          data: { language: "en", segments: [], ...data },
          provenance: {
            analyzer: pinned.analyzer,
            analyzerVersion: pinned.analyzerVersion,
            sourceSha256: input.sourceSha256,
            inputSha256: input.inputSha256,
            runtime: pinned.runtime,
            runtimeVersion: pinned.runtimeVersion,
            model: { name: `faster-whisper-${base.asr.model}`, version: base.modelRevision },
          },
        },
        inferenceParameters: {
          asr: {
            ...base.asr,
            effectiveDevice: base.asr.device,
            effectiveComputeType: base.asr.compute_type,
            alignmentAlgorithm: base.asrAlgorithm,
            nativeCpuProfile: pinned.nativeCpuProfile,
            numpyCpuProfile: pinned.numpyCpuProfile,
            numpyVersion: pinned.numpyVersion,
          },
        },
      },
    );
  const { detectorVersion, lexicons } = pinned.disfluencies;
  const span = { type: "filler", startUs: "0", endUs: "1", confidence: 0.9 };
  for (const spans of [[], [span]])
    assert.equal(matches({ disfluencies: { detectorVersion, lexicons, spans } }), true);
  // An earlier release's worker wrote no marks, or marks by other rules or another lexicon.
  assert.equal(matches({}), false);
  assert.equal(
    matches({ disfluencies: { detectorVersion: "us203-v0", lexicons, spans: [] } }),
    false,
  );
  assert.equal(
    matches({
      disfluencies: {
        detectorVersion,
        lexicons: [{ language: "ar", version: "1.0.0" }],
        spans: [],
      },
    }),
    false,
  );
});

test("a faces receipt matches only its own model, runtime and settings", () => {
  const pinned = ANALYZER_RUNTIMES.faces;
  const input = {
    projectId: "project",
    sourceSha256: "a".repeat(64),
    durationUs: "8000000",
    variant: inputVariant("faces"),
    inputSha256: "b".repeat(64),
  };
  const { version: _version, ...settings } = base.faces;
  const matches = (provenance: object, parameters: object = {}) =>
    receiptMatches(
      "faces",
      base,
      input,
      { ffmpegVersion: "7" },
      {
        result: {
          status: "completed",
          data: { tracks: [] },
          provenance: {
            analyzer: pinned.analyzer,
            analyzerVersion: pinned.analyzerVersion,
            sourceSha256: input.sourceSha256,
            inputSha256: input.inputSha256,
            runtime: pinned.runtime,
            runtimeVersion: pinned.runtimeVersion,
            model: {
              name: pinned.modelName,
              version: pinned.modelVersion,
              sha256: pinned.modelSha256,
            },
            ...provenance,
          },
        },
        inferenceParameters: {
          faces: { ...settings, sampledFrames: 40, droppedTracks: 0, ...parameters },
        },
      },
    );
  assert.equal(matches({}), true);
  assert.equal(matches({ runtimeVersion: "0.10.32" }), false);
  assert.equal(matches({ inputSha256: "c".repeat(64) }), false);
  assert.equal(matches({ model: { name: pinned.modelName, sha256: "0".repeat(64) } }), false);
  assert.equal(matches({}, { samples_per_second: 10 }), false);
  assert.equal(matches({}, { device: "gpu" }), false);
});
