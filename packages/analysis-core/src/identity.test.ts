import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisConfiguration, type AnalysisConfiguration } from "./configuration.js";
import { analyzerIdentity, inputVariant, receiptMatches } from "./identity.js";
import { type Analyzer } from "./contracts.js";

const ANALYZERS: readonly Analyzer[] = ["transcript", "audio", "speech"];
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
  assert.equal(new Set(identities(base)).size, 3);
  assert.deepEqual(changed(analysisConfiguration({})), []);
  for (const [environment, analyzer] of [
    [{ EDITAGENT_ASR_BEAM_SIZE: "4" }, "transcript"],
    [{ EDITAGENT_ASR_MODEL: "tiny" }, "transcript"],
    [{ EDITAGENT_ASR_TIMEOUT_MS: "1000" }, "transcript"],
    [{ EDITAGENT_VAD_PADDING_US: "200000" }, "speech"],
  ] as const)
    assert.deepEqual(changed(analysisConfiguration(environment)), [analyzer]);
  for (const [field, analyzer] of [
    ["asrAlgorithm", "transcript"],
    ["modelRevision", "transcript"],
    ["fasterWhisperVersion", "transcript"],
    ["audioVersion", "audio"],
    ["vadVersion", "speech"],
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
  assert.deepEqual(identities(base, { variant: "proxy" }), [null, null, null]);
  const { asrAlgorithm: _removed, ...legacy } = base;
  assert.equal(identities(legacy as AnalysisConfiguration)[0], null);
  assert.deepEqual(identities({} as AnalysisConfiguration), [null, null, null]);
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
