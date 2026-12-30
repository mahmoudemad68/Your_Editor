import { test } from "node:test";
import assert from "node:assert/strict";
import { analysisConfiguration, FACES_DEFAULTS } from "./configuration.js";
import { configurationHash } from "./canonical.js";

test("configuration identity includes model, schema and actual deployment parameters", () => {
  const a = analysisConfiguration({}),
    b = analysisConfiguration({ EDITAGENT_ASR_MODEL: "tiny" });
  assert.equal(a.schemaVersion, "1.3.0");
  assert.notEqual(a.modelRevision, b.modelRevision);
  assert.notEqual(configurationHash(a), configurationHash(b));
  assert.notEqual(
    configurationHash(a),
    configurationHash(analysisConfiguration({ EDITAGENT_VAD_PADDING_US: "200000" })),
  );
  assert.deepEqual(a, analysisConfiguration({}));
  assert.equal(a.asrAlgorithm, "ct2-contextual-v29");
  assert.notEqual(
    configurationHash(a),
    configurationHash({ ...a, asrAlgorithm: "ct2-contextual-v6" }),
  );
});
test("unsafe deployment configuration fails before admission", () => {
  for (const env of [
    { EDITAGENT_ASR_TIMEOUT_MS: "0" },
    { EDITAGENT_ASR_CPU_THREADS: "999" },
    { EDITAGENT_ASR_SPEECH_THRESHOLD: "1" },
    { EDITAGENT_ASR_MODEL: "../../model" },
    { EDITAGENT_ASR_CHUNK_US: "30000000" },
    { EDITAGENT_VAD_PADDING_US: "-1" },
    { EDITAGENT_VAD_NEGATIVE_THRESHOLD: "0.9" },
    { EDITAGENT_VAD_TIMEOUT_MS: "null" },
    { EDITAGENT_FACES_SAMPLES_PER_SECOND: "0" },
    { EDITAGENT_FACES_SAMPLES_PER_SECOND: "11" },
    { EDITAGENT_FACES_DEVICE: "cuda" },
    { EDITAGENT_FACES_DETECTION_CONFIDENCE: "0.6" },
    { EDITAGENT_FACES_MIN_IOU: "1" },
    { EDITAGENT_FACES_MAX_GAP_US: "199999" },
    { EDITAGENT_FACES_TIMEOUT_MS: "1800001" },
  ])
    assert.throws(() => analysisConfiguration(env));
});

test("face settings come from the deployment, but the worker's version does not", () => {
  const { faces } = analysisConfiguration({
    EDITAGENT_FACES_SAMPLES_PER_SECOND: "10",
    EDITAGENT_FACES_MAX_GAP_US: "100000",
    EDITAGENT_FACES_DEVICE: "gpu",
    EDITAGENT_FACES_VERSION: "other",
  });
  assert.deepEqual(faces, {
    ...FACES_DEFAULTS,
    samples_per_second: 10,
    max_gap_us: 100000,
    device: "gpu",
  });
});

test("PostgreSQL JSONB key order cannot change configuration identity", () => {
  const original = analysisConfiguration({});
  const reordered = Object.fromEntries(Object.entries(original).reverse());
  assert.equal(configurationHash(original), configurationHash(reordered));
  assert.throws(() => configurationHash({ threshold: Number.NaN }));
});

test("invalid operator values cannot escape through JSON parser diagnostics", () => {
  for (const key of [
    "EDITAGENT_ASR_TIMEOUT_MS",
    "EDITAGENT_ASR_CPU_FALLBACK",
    "EDITAGENT_VAD_TIMEOUT_MS",
    "EDITAGENT_FACES_TIMEOUT_MS",
  ]) {
    assert.throws(
      () => analysisConfiguration({ [key]: "sensitive-operator-value" }),
      (error: unknown) =>
        error instanceof Error && error.message === "Invalid analysis deployment configuration.",
    );
  }
});
