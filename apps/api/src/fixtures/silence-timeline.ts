/** One 10 s, 25 fps clip with measured silences around three words. Shared by the silence tests. */
import { Timeline, createUuidV7, type TimelineSnapshot } from "@editagent/domain";
import { parseMediaAnalysis } from "@editagent/schemas";
import { analysisDocumentHash, contentHash } from "@editagent/tool-sdk";
import { type SilenceEvidence } from "../application/silence-review.js";
import type { StoredTimeline } from "../application/timeline-editor.js";

export const SOURCE_SHA = "a".repeat(64);
export const fixtureId = (n: number) =>
  createUuidV7(1_700_000_000_000 + n, new Uint8Array(10).fill(n % 256));

const span = (startUs: number, endUs: number) => ({
  startUs: String(startUs),
  endUs: String(endUs),
});
type Ranges = readonly (readonly [number, number])[];
export interface SilenceDocumentOptions {
  readonly asset: string;
  readonly silence?: Ranges;
  readonly words?: Ranges;
  readonly speech?: Ranges;
  readonly durationUs?: number;
  readonly analyzer?: string;
  readonly audio?: "completed" | "not_available";
  readonly transcript?: "completed" | "not_available";
}
/** Silences: 0–1 s, 2–4 s and 6–8 s. Words: 1.2–1.8 s, 4.2–5.8 s and 8.2–9.5 s. */
export function silenceDocument(options: SilenceDocumentOptions) {
  const {
      silence = [
        [0, 1_000_000],
        [2_000_000, 4_000_000],
        [6_000_000, 8_000_000],
      ],
      words = [
        [1_200_000, 1_800_000],
        [4_200_000, 5_800_000],
        [8_200_000, 9_500_000],
      ],
      durationUs = 10_000_000,
    } = options,
    absent = { status: "not_available" },
    provenance = {
      analyzer: options.analyzer ?? "ffmpeg-audio",
      analyzerVersion: "us204-v1",
      sourceSha256: SOURCE_SHA,
      configurationSha256: "b".repeat(64),
    };
  return parseMediaAnalysis({
    schemaVersion: "1.1.0",
    mediaAssetId: options.asset,
    source: { sha256: SOURCE_SHA, durationUs: String(durationUs) },
    provenance: { producer: "silence-review-fixture", producerVersion: "1" },
    sections: {
      metadata: absent,
      scenes: absent,
      faces: absent,
      objects: absent,
      audio:
        options.audio === "not_available"
          ? absent
          : {
              status: "completed",
              provenance,
              data: {
                silence: silence.map(([a, b]) => span(a, b)),
                energyCurve: [
                  { atUs: "500000", rmsDbfs: -90 },
                  { atUs: "2500000", rmsDbfs: -75 },
                  { atUs: "3000000", rmsDbfs: -70 },
                  { atUs: "5000000", rmsDbfs: -20 },
                ],
                ...(options.speech ? { speech: speechAnalysis(options.speech, durationUs) } : {}),
              },
            },
      transcript:
        options.transcript === "not_available"
          ? absent
          : {
              status: "completed",
              provenance: { ...provenance, analyzer: "silence-review-fixture" },
              data: {
                language: "en",
                segments: words.map(([a, b], index) => ({
                  id: `w${index}`,
                  text: `w${index}`,
                  ...span(a, b),
                  words: [{ text: `w${index}`, confidence: 0.9, ...span(a, b) }],
                })),
              },
            },
    },
  });
}
function speechAnalysis(regions: Ranges, durationUs: number) {
  return {
    schemaVersion: 1,
    source: {
      sourceId: "source",
      sourceSha256: SOURCE_SHA,
      artifactId: "audio",
      audioSha256: "c".repeat(64),
      sourceDurationUs: String(durationUs),
      scopeStartUs: "0",
      scopeEndUs: String(durationUs),
    },
    speechRegions: regions.map(([a, b]) => ({ ...span(a, b), confidence: 0.9 })),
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
}
/**
 * What the real analyzers store for a talking-head video: an energy point and a waveform peak every
 * 100 ms, a loudness point every second, 2.5 words a second and one second of silence in every four.
 */
export function longSilenceDocument(asset: string, seconds: number) {
  const document = silenceDocument({
    asset,
    durationUs: seconds * 1_000_000,
    ...longRanges(seconds),
  });
  const { audio } = document.sections;
  if (audio.status !== "completed") throw new Error("Unexpected fixture.");
  const points = (count: number, stepUs: number) =>
    Array.from({ length: count }, (_, i) => ({ i, atUs: String(i * stepUs) }));
  // Full-precision levels, as the analyzer writes them. One second in every four is quiet.
  const amplitude = (i: number) => (i % 40 < 10 ? 0.0002 : 0.1) * (1 + Math.sin(i) / 3);
  return parseMediaAnalysis({
    ...document,
    schemaVersion: "1.2.0",
    sections: {
      ...document.sections,
      audio: {
        ...audio,
        data: {
          ...audio.data,
          energyCurve: points(seconds * 10, 100_000).map(({ i, atUs }) => ({
            atUs,
            rmsDbfs: 20 * Math.log10(amplitude(i)),
          })),
          waveformPeaks: points(seconds * 10, 100_000).map(({ i, atUs }) => ({
            atUs,
            minimum: -amplitude(i) * 1.5,
            maximum: amplitude(i) * 1.4,
          })),
          shortTermLoudness: points(seconds, 1_000_000).map(({ i, atUs }) => ({
            atUs,
            lufs: -20 + Math.sin(i),
          })),
        },
      },
    },
  });
}
function longRanges(seconds: number) {
  const silence: [number, number][] = [],
    words: [number, number][] = [];
  for (let start = 0; start + 4 <= seconds; start += 4) {
    const at = start * 1_000_000;
    silence.push([at, at + 1_000_000]);
    for (let word = 0; word < 10; word++)
      words.push([at + 1_050_000 + word * 290_000, at + 1_050_000 + word * 290_000 + 250_000]);
  }
  return { silence, words };
}
export function silenceEvidence(options: SilenceDocumentOptions): SilenceEvidence {
  const document = silenceDocument(options);
  return { document, sourceSha256: SOURCE_SHA, analysisSha256: analysisDocumentHash(document) };
}

export const CLIP = fixtureId(10);
export const ASSET = fixtureId(3);
export function silenceTimeline(change: (snapshot: TimelineSnapshot) => void = () => undefined) {
  const snapshot: TimelineSnapshot = {
    id: fixtureId(1),
    projectId: fixtureId(2),
    createdAt: "0",
    composition: {
      width: 320,
      height: 180,
      frameRate: { numerator: "25", denominator: "1" },
      durationUs: "10000000",
    },
    sources: [{ id: ASSET, kind: "video", durationUs: "10000000" }],
    tracks: [
      {
        id: fixtureId(4),
        timelineId: fixtureId(1),
        kind: "video",
        transitions: [],
        clips: [
          {
            id: CLIP,
            trackId: fixtureId(4),
            kind: "video",
            inPoint: "0",
            outPoint: "10000000",
            timelineStartUs: "0",
            sourceId: ASSET,
            text: null,
            componentId: null,
            opacity: 1,
            volumeDb: 0,
            effects: [],
          },
        ],
      },
    ],
  };
  change(snapshot);
  return storedTimeline(Timeline.restore(snapshot));
}
export const storedTimeline = (timeline: Timeline): StoredTimeline => ({
  timeline,
  stateSha256: contentHash(timeline.toSnapshot()),
});
