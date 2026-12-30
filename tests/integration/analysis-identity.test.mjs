/** US-423: the identity scheduled in TypeScript must describe the locked Python workers. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ANALYZER_RUNTIMES,
  ASR_MODEL_REVISIONS,
  FACES_DEFAULTS,
} from "../../packages/analysis-core/dist/index.js";

const worker = new URL("../../workers/ai-worker/", import.meta.url);
const read = (file) => readFileSync(new URL(file, worker), "utf8");
const infrastructure = (file) => read(`src/editagent_ai_worker/infrastructure/${file}`);
function only(source, pattern) {
  const found = [...source.matchAll(pattern)];
  assert.equal(found.length, 1, String(pattern));
  return found[0][1];
}
const constant = (file, name) =>
  only(infrastructure(file), new RegExp(`^${name} = "([^"]+)"\\r?$`, "gm"));
const locked = (name) =>
  only(read("uv.lock"), new RegExp(`^name = "${name}"\\r?\\nversion = "([^"]+)"`, "gm"));

test("transcript identity names the worker's versions, profiles and models", () => {
  const { transcript } = ANALYZER_RUNTIMES;
  const adapter = infrastructure("faster_whisper.py");
  assert.equal(only(adapter, /"analyzer": "([^"]+)"/g), transcript.analyzer);
  assert.equal(only(adapter, /"analyzerVersion": "([^"]+)"/g), transcript.analyzerVersion);
  assert.equal(only(adapter, /"runtime": "([^"]+)"/g), transcript.runtime);
  assert.equal(locked("ctranslate2"), transcript.runtimeVersion);
  assert.equal(locked("numpy"), transcript.numpyVersion);
  assert.equal(constant("config.py", "ASR_NATIVE_PROFILE"), transcript.nativeCpuProfile);
  assert.equal(constant("asr_features.py", "NUMPY_CPU_PROFILE"), transcript.numpyCpuProfile);
  for (const [model, revision] of Object.entries(ASR_MODEL_REVISIONS))
    assert.equal(
      only(
        infrastructure("asr_model.py"),
        new RegExp(`"${model}": \\{\\s*"revision": "([^"]+)"`, "g"),
      ),
      revision,
    );
});

test("transcript identity names the detector and every lexicon file the worker ships", () => {
  const { detectorVersion, lexicons } = ANALYZER_RUNTIMES.transcript.disfluencies;
  assert.equal(
    only(
      read("src/editagent_ai_worker/domain/analysis/disfluency.py"),
      /^DETECTOR_VERSION = "([^"]+)"\r?$/gm,
    ),
    detectorVersion,
  );
  const directory = new URL("src/editagent_ai_worker/infrastructure/lexicons/", worker);
  assert.deepEqual(
    readdirSync(directory)
      .sort()
      .map((file) => {
        const { language, version } = JSON.parse(readFileSync(new URL(file, directory), "utf8"));
        assert.equal(file, `${language}.json`);
        return { language, version };
      }),
    lexicons,
  );
});

test("speech identity names the worker's adapter, runtime and model", () => {
  const { speech } = ANALYZER_RUNTIMES;
  assert.equal(constant("silero_vad.py", "ADAPTER_VERSION"), speech.analyzerVersion);
  assert.equal(constant("vad_model.py", "MODEL_NAME"), speech.modelName);
  assert.equal(constant("vad_model.py", "MODEL_VERSION"), speech.modelVersion);
  assert.equal(constant("vad_model.py", "MODEL_SHA256"), speech.modelSha256);
  assert.equal(locked("onnxruntime"), speech.runtimeVersion);
  assert.equal(locked("numpy"), speech.numpyVersion);
  assert.match(
    read("src/editagent_ai_worker/composition/analysis_job.py"),
    new RegExp(`"analyzer": "${speech.analyzer}"`),
  );
});

test("faces identity names the worker's analyzer, runtime and model", () => {
  const { faces } = ANALYZER_RUNTIMES;
  const composition = read("src/editagent_ai_worker/composition/faces.py");
  assert.equal(constant("mediapipe_faces.py", "ANALYZER_NAME"), faces.analyzer);
  assert.equal(constant("mediapipe_faces.py", "RUNTIME"), faces.runtime);
  assert.equal(only(composition, /^ANALYZER_VERSION = "([^"]+)"\r?$/gm), faces.analyzerVersion);
  assert.equal(FACES_DEFAULTS.version, faces.analyzerVersion);
  assert.equal(constant("face_model.py", "MODEL_NAME"), faces.modelName);
  assert.equal(constant("face_model.py", "MODEL_VERSION"), faces.modelVersion);
  assert.equal(constant("face_model.py", "MODEL_SHA256"), faces.modelSha256);
  assert.equal(locked("mediapipe"), faces.runtimeVersion);
});

test("the scheduled face settings and the worker's own defaults are the same", () => {
  const { version: _version, ...expected } = FACES_DEFAULTS;
  const settings = infrastructure("face_config.py").matchAll(
    /^ {4}(\w+): (?:int|float|Literal\S+(?: "\w+"\])?) = (?:Field\(default=)?("?[\w.]+"?)/gm,
  );
  assert.deepEqual(
    Object.fromEntries(
      [...settings].map(([, name, value]) => [name, JSON.parse(value.replaceAll("_", ""))]),
    ),
    expected,
  );
});
