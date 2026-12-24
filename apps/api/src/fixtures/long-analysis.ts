/**
 * What the real analyzers store for a talking-head video: an energy point and a waveform peak every
 * 100 ms, a loudness point every second, and 2.5 words a second, as ten words in every four seconds.
 */
import { parseMediaAnalysis } from "@editagent/schemas";

export function longAnalysis(asset: string, sourceSha256: string, seconds: number) {
  const absent = { status: "not_available" },
    provenance = {
      analyzer: "long-analysis-fixture",
      analyzerVersion: "1",
      sourceSha256,
      configurationSha256: "b".repeat(64),
    },
    // Full-precision levels, as the analyzer writes them. One second in every four is quiet.
    level = (i: number) => (i % 40 < 10 ? 0.0002 : 0.1) * (1 + Math.sin(i) / 3),
    points = (count: number, stepUs: number) =>
      Array.from({ length: count }, (_, i) => ({ i, atUs: String(i * stepUs) }));
  const segments = Array.from({ length: seconds / 4 }, (_, s) => {
    const words = Array.from({ length: 10 }, (_, w) => {
      const start = s * 4_000_000 + 1_050_000 + w * 290_000;
      return {
        text: `w${s * 10 + w}`,
        startUs: String(start),
        endUs: String(start + 250_000),
        confidence: 0.9,
      };
    });
    return {
      id: `s${s}`,
      text: words.map((w) => w.text).join(" "),
      startUs: words[0]!.startUs,
      endUs: words.at(-1)!.endUs,
      words,
    };
  });
  return parseMediaAnalysis({
    schemaVersion: "1.2.0",
    mediaAssetId: asset,
    source: { sha256: sourceSha256, durationUs: String(seconds * 1_000_000) },
    provenance: { producer: "long-analysis-fixture", producerVersion: "1" },
    sections: {
      metadata: absent,
      scenes: absent,
      faces: absent,
      objects: absent,
      transcript: {
        status: "completed",
        provenance: {
          ...provenance,
          // Captions accept this model name only. No inference made the words.
          model: { name: "faster-whisper-small", version: "1", sha256: "c".repeat(64) },
        },
        data: { language: "en", segments },
      },
      audio: {
        status: "completed",
        provenance,
        data: {
          energyCurve: points(seconds * 10, 100_000).map(({ i, atUs }) => ({
            atUs,
            rmsDbfs: 20 * Math.log10(level(i)),
          })),
          waveformPeaks: points(seconds * 10, 100_000).map(({ i, atUs }) => ({
            atUs,
            minimum: -level(i) * 1.5,
            maximum: level(i) * 1.4,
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
