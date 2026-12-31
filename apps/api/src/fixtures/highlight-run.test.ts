/** US-307 and US-308 fixture for the PostgreSQL highlight and short-form runs: a constructed interview, its analysis document
 * and a synthetic cassette. No reply was recorded from a provider and none is language
 * understanding. Replies go through the real replay port and the real validators. */
import { createHash } from "node:crypto";
import type { TimelineSnapshot } from "@editagent/domain";
import { contentHash } from "@editagent/tool-sdk";
import {
  ProviderError,
  ReplayProvider,
  isolatedJson,
  requestHash,
  type LanguageModel,
  type ModelRequest,
  type ProviderCapabilities,
} from "@editagent/agent-core";
import type {
  EditPlanV1_1,
  HighlightScoresV1,
  LoopConfigurationV1_1,
  LoopConfigurationV1_3,
  RevisionReading,
  RunTarget,
  ShortFormReading,
} from "@editagent/schemas";
import { qualificationCapabilities } from "./agent-loop-provider.test.js";

/** One sentence each, with the relevance, clarity and hook score in the cassette. */
export const highlightLines = [
  ["Hello everyone and welcome back to another episode of the show.", 5, 60, 5],
  ["Today I am joined by Sara who runs a small bakery in Cairo.", 40, 80, 20],
  ["Before we start please remember to subscribe to the channel.", 0, 60, 0],
  ["Two years ago we were losing money on every single loaf we sold.", 90, 90, 98],
  ["We raised our prices by twenty percent and expected customers to leave.", 92, 85, 60],
  ["بعد شهر واحد زادت المبيعات لأن الناس ربطوا السعر بالجودة.", 90, 80, 55],
  ["Um so yeah that was kind of the thing you know what I mean.", 5, 10, 0],
  ["The lesson is to test one price for one month before you decide.", 95, 95, 60],
  ["My cousin also has a shop but that is another story entirely.", 5, 30, 5],
  ["Every Friday we write down the three products that made a profit.", 80, 85, 30],
  ["If a product loses money for four weeks we simply stop baking it.", 85, 90, 40],
  ["The coffee machine broke yesterday so please excuse the noise.", 0, 50, 5],
  ["Thank you Sara and thank you all for watching until the end.", 5, 60, 0],
] as const;
export const OPENING_LINE = 3;
export const RATIONALE = { kept: "Concrete pricing advice.", other: "Not about pricing." } as const;

const HESITATION = "um";
/** 0.3 s per word, 40 ms between words and 0.5 s between sentences, off the frame grid. A hesitant
 * speaker says "um" after four words of every sentence. */
export function highlightTranscript(hesitant = false) {
  let at = 13_000;
  const segments = highlightLines.map(([line], n) => {
    const spoken: string[] = line.split(" ");
    if (hesitant) spoken.splice(4, 0, HESITATION);
    const text = spoken.join(" ");
    const words = spoken.map((word) => {
      const w = { text: word, startUs: String(at), endUs: String(at + 300_000) };
      at += 340_000;
      return w;
    });
    at += 460_000;
    return { id: `s${n}`, text, startUs: words[0]!.startUs, endUs: words.at(-1)!.endUs, words };
  });
  return { segments, durationUs: String(Math.ceil(at / 40_000) * 40_000) };
}
/** What the speech detector stores for this recording: one region for each sentence. */
const highlightSpeech = (asset: string, sourceSha256: string, hesitant: boolean) => {
  const { segments, durationUs } = highlightTranscript(hesitant);
  return {
    schemaVersion: 1,
    source: {
      sourceId: asset,
      sourceSha256,
      artifactId: "audio",
      audioSha256: "c".repeat(64),
      sourceDurationUs: durationUs,
      scopeStartUs: "0",
      scopeEndUs: durationUs,
    },
    speechRegions: segments.map(({ startUs, endUs }) => ({ startUs, endUs, confidence: 0.9 })),
    provenance: {
      adapterVersion: "silero-onnx-stream-v1",
      modelName: "silero-vad",
      modelVersion: "v6-faster-whisper-1.2.1",
      modelSha256: "4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2",
      runtime: "onnxruntime",
      runtimeVersion: "1",
      numpyVersion: "1",
      normalizedPcmSha256: "d".repeat(64),
      configuration: {
        speechThreshold: 0.5,
        negativeThreshold: 0.35,
        minSpeechUs: "250000",
        minSilenceUs: "100000",
        paddingUs: "30000",
      },
      sampleRate: 16000,
      windowSamples: 512,
      contextSamples: 64,
      threads: 1,
      device: "cpu",
      confidenceAggregation: "sample_weighted_mean_in_padded_region",
    },
  };
};
/** One face in a wide shot, twice a second for the whole recording. */
const highlightFaces = (sourceSha256: string, durationUs: string) => ({
  status: "completed",
  data: {
    tracks: [
      {
        id: "speaker",
        startUs: "0",
        endUs: durationUs,
        observations: Array.from({ length: Math.ceil(Number(durationUs) / 500_000) }, (_, i) => ({
          atUs: String(i * 500_000),
          boundingBox: { x: 0.4, y: 0.2, width: 0.12, height: 0.2 },
          confidence: 0.9,
        })),
      },
    ],
  },
  provenance: {
    analyzer: "constructed-faces",
    analyzerVersion: "1",
    sourceSha256,
    configurationSha256: "b".repeat(64),
  },
});
/** A hesitant speaker also has measured silence, which the cleanup stage needs. `heard` adds the
 * regions of the speech detector, which the music stage needs, and `seen` the face detections that the
 * B-roll stage needs. */
export function highlightAnalysis(
  asset: string,
  sourceSha256: string,
  hesitant = false,
  heard = false,
  seen = false,
) {
  const { segments, durationUs } = highlightTranscript(hesitant),
    absent = { status: "not_available" };
  return {
    schemaVersion: "1.2.0",
    mediaAssetId: asset,
    source: { sha256: sourceSha256, durationUs },
    provenance: { producer: "constructed-highlight-fixture", producerVersion: "1" },
    sections: {
      metadata: absent,
      transcript: {
        status: "completed",
        data: { language: "en", segments },
        provenance: {
          analyzer: "constructed-highlight-fixture",
          analyzerVersion: "1",
          sourceSha256,
          configurationSha256: "b".repeat(64),
          // The evidence reader accepts this model name only. No inference made these words.
          model: { name: "faster-whisper-small", version: "constructed", sha256: "c".repeat(64) },
        },
      },
      audio:
        hesitant || heard
          ? {
              status: "completed",
              data: {
                ...(hesitant ? { silence: [{ startUs: "0", endUs: "13000" }] } : {}),
                ...(heard ? { speech: highlightSpeech(asset, sourceSha256, hesitant) } : {}),
              },
              provenance: {
                analyzer: "ffmpeg-audio",
                analyzerVersion: "us204-v1",
                sourceSha256,
                configurationSha256: "b".repeat(64),
              },
            }
          : absent,
      scenes: absent,
      faces: seen ? highlightFaces(sourceSha256, durationUs) : absent,
      objects: absent,
    },
  };
}
export const highlightConfiguration = (targetDurationUs: string): LoopConfigurationV1_1 => ({
  schemaVersion: "1.1.0",
  creator: {
    request: "The best moments about pricing for owners of small shops",
    preferences: "",
    creativity: "balanced",
  },
  requiredCapabilities: ["highlights", "render"],
  analysisRequirement: "transcript",
  highlights: { targetDurationUs, audience: "owners of small food shops" },
  limits: {
    maxIterations: 6,
    maxTools: 2,
    reservedTokens: 2_000_000,
    reservedCostMicros: 0,
    maxOutputTokens: 1024,
  },
});
/** A 30-second Reel, unless the test sets other fields. Null is a run whose creator set none. */
export const shortFormConfiguration = (
  request: string,
  target: RunTarget | null = { platform: "reels", durationUs: "30000000" },
): LoopConfigurationV1_3 => ({
  schemaVersion: "1.3.0",
  creator: { request, preferences: "", creativity: "balanced" },
  requiredCapabilities: ["highlights", "remove_ranges", "reframe", "timed_captions", "render"],
  analysisRequirement: "transcript",
  shortForm: { audience: "owners of small food shops", ...(target ? { target } : {}) },
  limits: {
    maxIterations: 8,
    maxTools: 8,
    reservedTokens: 2_000_000,
    reservedCostMicros: 0,
    maxOutputTokens: 1024,
  },
});
const capabilities: ProviderCapabilities = {
  ...qualificationCapabilities,
  modelId: "highlight-replay",
  contextWindow: 131_072,
};

/** Answers the plan or reading request and every scoring request. `requests` counts them. */
export function highlightModel(
  snapshot: TimelineSnapshot,
  reading?: ShortFormReading | RevisionReading,
) {
  let requests = 0;
  const structured = (request: ModelRequest, signal: AbortSignal) => {
    requests++;
    const message = JSON.parse(request.messages.at(-1)!.content) as {
      task?: string;
      untrustedData: { units: { unit: number; text: string }[] };
      context: {
        prompt: { provenance: { promptId: string; promptVersion: string; templateHash: string } };
      };
      trustedRuntime: { highlights: { targetDurationUs: string } };
    };
    const scores = (): HighlightScoresV1 => ({
      scores: message.untrustedData.units.map(({ unit, text }) => {
        const [, relevance, clarity, hook] = highlightLines.find(
          ([line]) => line === text.replace(` ${HESITATION} `, " "),
        )!;
        return {
          unit,
          relevance,
          clarity,
          hook,
          rationale: relevance > 50 ? RATIONALE.kept : RATIONALE.other,
        };
      }),
    });
    const plan = (): EditPlanV1_1 => {
      const { promptId, promptVersion, templateHash } = message.context.prompt.provenance;
      return {
        schemaVersion: "1.1.0",
        projectId: snapshot.projectId,
        timelineId: snapshot.id,
        sourceSha256: contentHash(snapshot),
        goals: ["pricing lessons"],
        targetDurationUs: message.trustedRuntime.highlights.targetDurationUs,
        selectedMedia: [snapshot.sources[0]!.id],
        steps: [
          {
            id: "select",
            tool: "editing.select-highlights",
            version: "1.0.0",
            clipId: snapshot.tracks[0]!.clips[0]!.id,
          },
        ],
        provenance: {
          contextSha256: createHash("sha256").update(isolatedJson(message.context)).digest("hex"),
          promptId,
          promptVersion,
          templateHash,
          dataAuthority: "untrusted_model_proposal",
        },
        stopCriteria: { afterSteps: 1, render: true, validateOutput: true },
      };
    };
    return new ReplayProvider(capabilities, [
      {
        mode: "structured",
        requestSha256: requestHash("structured", request),
        reply: {
          text: null,
          structured:
            message.task === "read_short_form_request" || message.task === "read_revision_request"
              ? reading
              : message.task
                ? scores()
                : plan(),
          calls: [],
        },
        syntheticUsage: { inputTokens: 17, outputTokens: 23 },
      },
    ]).structured(request, signal);
  };
  const unsupported = async (): Promise<never> => {
    throw new ProviderError("unsupported_mode");
  };
  const model: LanguageModel = {
    capabilities,
    chat: unsupported,
    vision: unsupported,
    tools: unsupported,
    structured,
  };
  return { model, requests: () => requests };
}
