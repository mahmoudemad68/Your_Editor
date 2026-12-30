/**
 * US-423: what makes one analyzer's stored result reusable.
 *
 * `analyzerIdentity` is known before dispatch and is stored on the task.
 * `receiptMatches` then checks that the worker that produced a result really was
 * the declared one. Reuse needs both, so neither a stale worker nor an old
 * receipt can vouch for itself. Scope is one project: the project is part of the
 * identity and callers also filter by it.
 */
import { createHash } from "node:crypto";
import { type AnalysisConfiguration, ASR_MODEL_REVISIONS } from "./configuration.js";
import { configurationHash } from "./canonical.js";
import { type Analyzer } from "./contracts.js";

/**
 * Versions the workers write to their receipts. The Python values and the locked
 * runtime versions are compared with the worker sources by
 * tests/integration/analysis-identity.test.mjs, the acoustic ones by the media
 * worker's tests.
 */
export const ANALYZER_RUNTIMES = Object.freeze({
  transcript: Object.freeze({
    analyzer: "faster-whisper",
    analyzerVersion: "us201-v1",
    runtime: "ctranslate2",
    runtimeVersion: "4.8.2",
    numpyVersion: "2.4.6",
    nativeCpuProfile: "onednn-avx2-strict-v4",
    numpyCpuProfile: "numpy-avx2-log-v2",
    // US-203: the marks are part of the transcript section, so their rules are part of its identity.
    disfluencies: Object.freeze({
      detectorVersion: "us203-v2",
      lexicons: Object.freeze([
        Object.freeze({ language: "ar", version: "1.1.0" }),
        Object.freeze({ language: "en", version: "1.1.0" }),
      ]),
    }),
  }),
  speech: Object.freeze({
    analyzer: "silero-vad",
    analyzerVersion: "silero-onnx-stream-v1",
    runtime: "onnxruntime",
    runtimeVersion: "1.31.0",
    numpyVersion: "2.4.6",
    modelName: "silero-vad",
    modelVersion: "v6-faster-whisper-1.2.1",
    modelSha256: "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2",
  }),
  audio: Object.freeze({ analyzer: "ffmpeg-audio", runtime: "ffmpeg" }),
  faces: Object.freeze({
    analyzer: "mediapipe-face-detector",
    analyzerVersion: "us207-v1",
    runtime: "mediapipe",
    runtimeVersion: "0.10.33",
    modelName: "blaze_face_full_range",
    modelVersion: "float16-1",
    modelSha256: "3698b18f063835bc609069ef052228fbe86d9c9a6dc8dcb7c7c2d69aed2b181b",
  }),
});

/** The acoustic analyzer's effective parameters, in the order it hashes them. */
export const ACOUSTIC_PARAMETERS = Object.freeze({
  silenceNoiseDb: -60,
  minimumSilenceUs: "200000",
  bucketUs: "100000",
  sampleRate: 48000,
  timeoutMs: 120000,
  waveformChannels: "ffmpeg-mono-downmix",
  waveformFloorDbfs: -200,
});

/** Verified facts about the asset and the derivative the analyzer would read. */
export type AnalyzerInput = {
  projectId: string;
  sourceSha256: string;
  durationUs: string;
  variant: string;
  inputSha256: string;
};
/** The coordinator runs beside the acoustic analyzer, so it can probe this before dispatch. */
export type AcousticRuntime = { ffmpegVersion: string };
export type AnalysisReceipt = { result: unknown; inferenceParameters: unknown };

const INPUT_VARIANTS = Object.freeze({
  transcript: "asr",
  speech: "asr",
  audio: "mix",
  faces: "proxy",
} as const);
export const inputVariant = (analyzer: Analyzer) => INPUT_VARIANTS[analyzer];

function effectiveParameters(analyzer: Analyzer, configuration: AnalysisConfiguration) {
  // The configuration type names the defaults; the deployed model is a wider choice.
  const model: string = configuration.asr.model;
  // Each analyzer's own limits are included: they decide whether a result exists.
  switch (analyzer) {
    case "transcript":
      return {
        settings: configuration.asr,
        modelRevision: configuration.modelRevision,
        // Tiny recovers language plans and alignment with the pinned Small model.
        fallbackModelRevision: model === "tiny" ? ASR_MODEL_REVISIONS.small : null,
        fasterWhisperVersion: configuration.fasterWhisperVersion,
        algorithm: configuration.asrAlgorithm,
        language: "auto",
        runtime: ANALYZER_RUNTIMES.transcript,
      };
    case "speech":
      return {
        settings: configuration.vad,
        version: configuration.vadVersion,
        runtime: ANALYZER_RUNTIMES.speech,
      };
    case "audio":
      return { settings: ACOUSTIC_PARAMETERS, runtime: ANALYZER_RUNTIMES.audio };
    case "faces":
      return { settings: configuration.faces, runtime: ANALYZER_RUNTIMES.faces };
  }
}

function analyzerVersion(analyzer: Analyzer, configuration: AnalysisConfiguration): string {
  return analyzer === "audio"
    ? configuration.audioVersion
    : ANALYZER_RUNTIMES[analyzer].analyzerVersion;
}

/** Null means the identity cannot be proven before dispatch, which is always a miss. */
export function analyzerIdentity(
  analyzer: Analyzer,
  configuration: AnalysisConfiguration,
  input: AnalyzerInput,
): string | null {
  if (input.variant !== inputVariant(analyzer)) return null;
  try {
    // Only the worker learns whether CUDA was available or fell back to the CPU.
    if (
      analyzer === "transcript" &&
      configuration.asr.device !== "cpu" &&
      configuration.asr.cpu_fallback
    )
      return null;
    return configurationHash({
      scheme: "us423-v1",
      projectId: input.projectId,
      sourceSha256: input.sourceSha256,
      analyzer,
      analyzerVersion: analyzerVersion(analyzer, configuration),
      parametersSha256: configurationHash({
        ...effectiveParameters(analyzer, configuration),
        input: {
          kind: analyzer === "faces" ? "proxy" : "extracted-audio",
          variant: input.variant,
          sha256: input.inputSha256,
          durationUs: input.durationUs,
        },
      }),
    });
  } catch {
    // An older stored configuration can lack a field this scheme needs.
    return null;
  }
}

/** Every expected field is present and equal; other recorded fields are ignored. */
function includes(actual: unknown, expected: unknown): boolean {
  if (typeof expected !== "object" || expected === null) return actual === expected;
  return (
    typeof actual === "object" &&
    actual !== null &&
    Object.entries(expected).every(([key, value]) =>
      includes((actual as Record<string, unknown>)[key], value),
    )
  );
}

export function receiptMatches(
  analyzer: Analyzer,
  configuration: AnalysisConfiguration,
  input: AnalyzerInput,
  acoustic: AcousticRuntime,
  receipt: AnalysisReceipt,
): boolean {
  const { analyzer: name, runtime } = ANALYZER_RUNTIMES[analyzer];
  const section = (extra: object) => ({
    status: "completed",
    provenance: {
      analyzer: name,
      analyzerVersion: analyzerVersion(analyzer, configuration),
      sourceSha256: input.sourceSha256,
      inputSha256: input.inputSha256,
      runtime,
      ...extra,
    },
  });
  switch (analyzer) {
    case "transcript": {
      const pinned = ANALYZER_RUNTIMES.transcript;
      return (
        includes(receipt.result, {
          ...section({
            runtimeVersion: pinned.runtimeVersion,
            model: {
              name: `faster-whisper-${configuration.asr.model}`,
              version: configuration.modelRevision,
            },
          }),
          data: { disfluencies: pinned.disfluencies },
        }) &&
        includes(receipt.inferenceParameters, {
          asr: {
            ...configuration.asr,
            effectiveDevice: configuration.asr.device,
            effectiveComputeType: configuration.asr.compute_type,
            alignmentAlgorithm: configuration.asrAlgorithm,
            nativeCpuProfile: pinned.nativeCpuProfile,
            numpyCpuProfile: pinned.numpyCpuProfile,
            numpyVersion: pinned.numpyVersion,
          },
        })
      );
    }
    case "speech": {
      const pinned = ANALYZER_RUNTIMES.speech;
      const { vad } = configuration;
      return includes(receipt.result, {
        ...section({
          runtimeVersion: pinned.runtimeVersion,
          model: {
            name: pinned.modelName,
            version: pinned.modelVersion,
            sha256: pinned.modelSha256,
          },
        }),
        data: {
          speech: {
            provenance: {
              numpyVersion: pinned.numpyVersion,
              configuration: {
                speechThreshold: vad.speech_threshold,
                negativeThreshold: vad.negative_threshold,
                minSpeechUs: String(vad.min_speech_us),
                minSilenceUs: String(vad.min_silence_us),
                paddingUs: String(vad.padding_us),
              },
            },
          },
        },
      });
    }
    case "faces": {
      const pinned = ANALYZER_RUNTIMES.faces;
      const { version: _version, ...settings } = configuration.faces;
      return (
        includes(
          receipt.result,
          section({
            runtimeVersion: pinned.runtimeVersion,
            model: {
              name: pinned.modelName,
              version: pinned.modelVersion,
              sha256: pinned.modelSha256,
            },
          }),
        ) && includes(receipt.inferenceParameters, { faces: settings })
      );
    }
    case "audio":
      return includes(
        receipt.result,
        section({
          runtimeVersion: acoustic.ffmpegVersion,
          configurationSha256: createHash("sha256")
            .update(JSON.stringify(ACOUSTIC_PARAMETERS))
            .digest("hex"),
        }),
      );
  }
}
