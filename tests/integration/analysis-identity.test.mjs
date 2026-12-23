/** US-423: the identity scheduled in TypeScript must describe the locked Python workers. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ANALYZER_RUNTIMES,
  ASR_MODEL_REVISIONS,
  analysisConfiguration,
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
  const configuration = analysisConfiguration({});
  const adapter = infrastructure("faster_whisper.py");
  assert.equal(only(adapter, /"analyzer": "([^"]+)"/g), transcript.analyzer);
  assert.equal(only(adapter, /"analyzerVersion": "([^"]+)"/g), transcript.analyzerVersion);
  assert.equal(only(adapter, /"runtime": "([^"]+)"/g), transcript.runtime);
  assert.equal(locked("ctranslate2"), transcript.runtimeVersion);
  assert.equal(locked("numpy"), transcript.numpyVersion);
  assert.equal(locked("onnxruntime"), transcript.onnxruntimeVersion);
  assert.equal(locked("tokenizers"), transcript.tokenizersVersion);
  assert.equal(locked("faster-whisper"), configuration.fasterWhisperVersion);
  assert.equal(constant("faster_whisper.py", "ASR_ALGORITHM"), configuration.asrAlgorithm);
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
  // PyAV is locked but not part of the identity, because the adapter reads PCM itself.
  assert.match(adapter, /\bwave\.open\(/);
  for (const file of ["faster_whisper.py", "asr_features.py"])
    assert.doesNotMatch(infrastructure(file), /\bdecode_audio\b|^\s*(?:import|from) av\b/m);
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

/**
 * The acoustic identity knows FFmpeg only by the version it prints, so a new flag or
 * patch under the same version would keep reusing old results (QA-FUQF42C-1).
 */
const REVIEWED_FFMPEG = {
  version: "7.1.5-editagent1",
  recipeSha256: "9e71d1bf18f3128f49e2e0b6fe51dd9804e24172f136850260b4ff550fbcf4a1",
};
test("a changed FFmpeg build recipe is reviewed for its effect on acoustic results", () => {
  const script = readFileSync(
    new URL("../../workers/media-worker/build-ffmpeg.sh", import.meta.url),
    "utf8",
  );
  const start = script.indexOf("\ntar -xJf ");
  const end = script.indexOf("\nmake install\n");
  assert.ok(start > 0 && end > start, "The build recipe was not found");
  // The checksum pins the source; everything from unpacking to installing shapes the binary.
  const recipe = [
    only(script, /^expected=([0-9a-f]{64})$/gm),
    ...script.slice(start, end).split("\n"),
  ]
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  assert.deepEqual(
    {
      version: `${only(script, /^version=(\S+)$/gm)}-${only(script, /--extra-version=(\S+)/g)}`,
      recipeSha256: createHash("sha256").update(recipe.join("\n")).digest("hex"),
    },
    REVIEWED_FFMPEG,
    "The FFmpeg build changed. If it can alter audio decoding, resampling, silencedetect or " +
      "ebur128, bump --extra-version in build-ffmpeg.sh. Then update REVIEWED_FFMPEG.",
  );
});
