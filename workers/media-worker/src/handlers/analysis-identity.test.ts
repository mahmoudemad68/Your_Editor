import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ACOUSTIC_PARAMETERS,
  analysisConfiguration,
  receiptMatches,
} from "@editagent/analysis-core";
import {
  AUDIO_ANALYZER_VERSION,
  DEFAULT_AUDIO_ANALYSIS_CONFIG,
  FFmpegAudioAnalyzer,
  audioAnalysisParameters,
  ffmpegVersion,
} from "@editagent/media-core";

test("the scheduled acoustic identity is the one the deployed analyzer uses", () => {
  assert.equal(analysisConfiguration({}).audioVersion, AUDIO_ANALYZER_VERSION);
  // Serialized form, because receipts hash it in this order.
  assert.equal(
    JSON.stringify(ACOUSTIC_PARAMETERS),
    JSON.stringify(audioAnalysisParameters(DEFAULT_AUDIO_ANALYSIS_CONFIG)),
  );
});

test("a real acoustic receipt matches its intent and nothing else", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "analysis-identity-"));
  try {
    const filePath = path.join(directory, "mix.wav");
    execFileSync("ffmpeg", [
      ...["-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi"],
      ...["-i", "sine=frequency=440:sample_rate=48000:duration=1", "-c:a", "pcm_f32le", filePath],
    ]);
    const inputSha256 = createHash("sha256")
      .update(await readFile(filePath))
      .digest("hex");
    const input = {
      projectId: "project",
      sourceSha256: "a".repeat(64),
      durationUs: "1000000",
      variant: "mix",
      inputSha256,
    };
    const result: unknown = await new FFmpegAudioAnalyzer().analyze({
      filePath,
      durationUs: 1000000n,
      sourceSha256: input.sourceSha256,
      inputSha256,
      inputArtifactId: "artifact",
    });
    const configuration = analysisConfiguration({});
    const acoustic = { ffmpegVersion: await ffmpegVersion("ffmpeg", AbortSignal.timeout(5000)) };
    const matches = (change: Partial<typeof input>, runtime = acoustic) =>
      receiptMatches("audio", configuration, { ...input, ...change }, runtime, {
        result,
        inferenceParameters: null,
      });
    assert.equal(matches({}), true);
    assert.equal(matches({ sourceSha256: "b".repeat(64) }), false);
    assert.equal(matches({ inputSha256: "b".repeat(64) }), false);
    assert.equal(matches({}, { ffmpegVersion: `${acoustic.ffmpegVersion}-other` }), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
