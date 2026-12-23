import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  FFmpegAudioAnalyzer,
  DEFAULT_AUDIO_ANALYSIS_CONFIG,
  validateAudioAnalysisConfig,
} from "./audio-analyzer.js";
import {
  decimalSecondsUs,
  parseSilence,
  parseLoudness,
  parseLoudnessSummary,
  PcmBuckets,
} from "./audio-analysis-parsers.js";
import {
  AudioAnalysisV1_1Schema as AudioAnalysisSchema,
  MediaAnalysisV1_1Schema as MediaAnalysisSchema,
} from "@editagent/schemas";

function wav(
  seconds: number,
  amplitude: (sample: number) => number,
  rate = 48000,
  channels = 1,
): Buffer {
  const count = seconds * rate;
  const body = Buffer.alloc(44 + count * channels * 4);
  body.write("RIFF", 0);
  body.writeUInt32LE(body.length - 8, 4);
  body.write("WAVEfmt ", 8);
  body.writeUInt32LE(16, 16);
  body.writeUInt16LE(3, 20);
  body.writeUInt16LE(channels, 22);
  body.writeUInt32LE(rate, 24);
  body.writeUInt32LE(rate * channels * 4, 28);
  body.writeUInt16LE(channels * 4, 32);
  body.writeUInt16LE(32, 34);
  body.write("data", 36);
  body.writeUInt32LE(body.length - 44, 40);
  for (let n = 0; n < count; n++)
    for (let c = 0; c < channels; c++)
      body.writeFloatLE(c === 0 ? amplitude(n) : 0, 44 + (n * channels + c) * 4);
  return body;
}
/** The same float file with an explicit speaker layout (WAVE_FORMAT_EXTENSIBLE). */
function withChannelMask(bytes: Buffer, mask: number): Buffer {
  const extension = Buffer.alloc(24);
  extension.writeUInt16LE(22, 0);
  extension.writeUInt16LE(32, 2);
  extension.writeUInt32LE(mask, 4);
  Buffer.from("0300000000001000800000aa00389b71", "hex").copy(extension, 8);
  const output = Buffer.concat([bytes.subarray(0, 36), extension, bytes.subarray(36)]);
  output.writeUInt32LE(output.length - 8, 4);
  output.writeUInt32LE(40, 16);
  output.writeUInt16LE(0xfffe, 20);
  return output;
}
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
test("strict configurable thresholds, integer bucket timing and safe decimal conversion", () => {
  for (const silenceNoiseDb of [NaN, Infinity, -101, 1])
    assert.throws(() =>
      validateAudioAnalysisConfig({ ...DEFAULT_AUDIO_ANALYSIS_CONFIG, silenceNoiseDb }),
    );
  for (const minimumSilenceUs of [0n, -1n, 10000001n])
    assert.throws(() =>
      validateAudioAnalysisConfig({ ...DEFAULT_AUDIO_ANALYSIS_CONFIG, minimumSilenceUs }),
    );
  assert.equal(decimalSecondsUs("0"), 0n);
  assert.equal(decimalSecondsUs("0.0000005"), 1n);
  assert.equal(decimalSecondsUs("1.2345674"), 1234567n);
  assert.equal(decimalSecondsUs("9007199254.740993"), 9007199254740993n);
  for (const value of ["1e4", "NaN", "Infinity", "0.2\n", "1,2"])
    assert.throws(() => decimalSecondsUs(value));
});
test("silence boundaries, trailing closure and malformed diagnostics", () => {
  assert.deepEqual(
    parseSilence(
      "silence_start: 0\nsilence_end: 1 | silence_duration: 1\nsilence_start: 2\n",
      3000000n,
    ),
    [
      { startUs: "0", endUs: "1000000" },
      { startUs: "2000000", endUs: "3000000" },
    ],
  );
  for (const text of [
    "silence_start: NaN",
    "silence_end: 1 | silence_duration: 1",
    "silence_start: 2\nsilence_end: 1 | silence_duration: 1",
    "silence_start: 0\nsilence_start: 1",
    "silence_start: 0\nsilence_end: 4 | silence_duration: 4",
    "silence_start: 0\nsilence_end: 1 | silence_duration: 0.2",
  ])
    assert.throws(() => parseSilence(text, 3000000n));
  for (const text of [
    "",
    "Summary:\n I: NaN LUFS",
    "Summary:\n I: -23 LUFS\nLRA: Infinity LU\nPeak: 0 dBFS",
  ])
    assert.throws(() => parseLoudness(text, 3000000n));
  // Below 100 ms FFmpeg prints a summary and no time series.
  const short = "Summary:\n I: -70.0 LUFS\nLRA: 0.0 LU\nPeak: -21.1 dBFS";
  assert.throws(() => parseLoudness(short, 100000n), /short-term/);
  assert.deepEqual(parseLoudnessSummary(short), {
    integratedLufs: -70,
    loudnessRangeLu: 0,
    truePeakDbtp: -21.1,
  });
});
const loudnessLine = (t: string, lufs = -21.1) =>
  `[Parsed_ebur128_1 @ 0x1] t: ${t.padEnd(10)} TARGET:-23 LUFS    M: -21.1 S: ${lufs}     I: -21.1 LUFS       LRA:   0.0 LU`;
const loudnessSummary = "Summary:\n I: -21.1 LUFS\nLRA: 0.0 LU\nPeak: -18.1 dBFS";
/** One line per 100 ms, stamped with the last 48 kHz sample, as the ebur128 filter does. */
function loudnessLog(tenths: number, stamp: (seconds: number) => string): string {
  const lines = Array.from({ length: tenths }, (_, n) =>
    loudnessLine(stamp(((n + 1) * 4800 - 1) / 48000)),
  );
  return [...lines, loudnessSummary].join("\n");
}
const ffmpeg6 = (seconds: number) => String(Number(seconds.toPrecision(6)));
const ffmpeg7 = (seconds: number) => String(Number(seconds.toFixed(6)));
test("short-term loudness fits the contract at exactly 30 minutes and stays bounded", () => {
  const maximumUs = 1800000000n;
  assert.match(loudnessLog(18000, ffmpeg6), /t: 1800 /);
  assert.match(loudnessLog(18000, ffmpeg7), /t: 1799\.999979 /);
  for (const stamp of [ffmpeg6, ffmpeg7]) {
    const parsed = AudioAnalysisSchema.parse(parseLoudness(loudnessLog(18000, stamp), maximumUs));
    assert.equal(parsed.shortTermLoudness!.length, 1800);
    assert.ok(BigInt(parsed.shortTermLoudness!.at(-1)!.atUs) < maximumUs);
    // A final partial second has its own point; a whole one does not add a point at the end.
    for (const [tenths, durationUs, points] of [
      [1, 100000n, 1],
      [10, 1000000n, 1],
      [1200, 120000000n, 120],
      [1201, 120100000n, 121],
      [17995, 1799500000n, 1800],
    ] as const)
      assert.equal(
        parseLoudness(loudnessLog(tenths, stamp), durationUs).shortTermLoudness.length,
        points,
      );
  }
  // One more second of output than the validated duration.
  for (const stamp of [ffmpeg6, ffmpeg7])
    assert.throws(() => parseLoudness(loudnessLog(18010, stamp), maximumUs), /short-term time/);
  // The point limit does not depend on the caller having validated the duration.
  assert.throws(() => parseLoudness(loudnessLog(18010, ffmpeg7), 1801000000n), /Unbounded/);
  const parse = (...lines: string[]) =>
    parseLoudness([...lines, loudnessSummary].join("\n"), maximumUs);
  assert.throws(() => parse(loudnessLine("1800.000001")), /short-term time/);
  assert.throws(() => parse(loudnessLine("-1")), /short-term time/);
  assert.throws(() => parse(loudnessLine("NaN")), /timestamp/);
  assert.throws(() => parse(loudnessLine("1", 101)), /measurement/);
  // Alternating times would otherwise open a new point on every line.
  assert.throws(
    () => parse(...Array.from({ length: 5000 }, (_, n) => loudnessLine(String(n % 2)))),
    /Unordered/,
  );
  assert.throws(() => parse(loudnessLine("1800"), loudnessLine("1799.9")), /Unordered/);
});
test("the analyzer accepts exactly 30 minutes and refuses anything longer", async () => {
  const input = {
    filePath: path.join(tmpdir(), "audio-analysis-missing.wav"),
    sourceSha256: "0".repeat(64),
    inputSha256: "0".repeat(64),
    inputArtifactId: "duration-limit",
  };
  const analyzer = new FFmpegAudioAnalyzer();
  // The maximum passes admission and only then fails to find the file.
  await assert.rejects(analyzer.analyze({ ...input, durationUs: 1800000000n }), { code: "ENOENT" });
  for (const durationUs of [1800000001n, 1801000000n])
    await assert.rejects(analyzer.analyze({ ...input, durationUs }), /Invalid analysis duration/);
});
test("PCM chunk boundaries, exact buckets, dBFS energy and normalized peaks", () => {
  const bytes = Buffer.alloc(8000 * 4);
  for (let i = 0; i < 8000; i++) bytes.writeFloatLE(i % 2 ? -0.5 : 0.5, i * 4);
  const curve = new PcmBuckets(8000, 100000n, 1000000n);
  for (let i = 0; i < bytes.length; i += 317) curve.push(bytes.subarray(i, i + 317));
  curve.finish();
  assert.equal(curve.energyCurve.length, 10);
  assert.equal(curve.waveformPeaks.length, 10);
  assert.ok(Math.abs(curve.energyCurve[0]!.rmsDbfs + 6.020599913) < 1e-8);
  assert.deepEqual(curve.waveformPeaks[0], { atUs: "0", minimum: -0.5, maximum: 0.5 });
  assert.throws(() => new PcmBuckets(8000, 100000n, 1000000n).finish());
});
/** Lines in the format FFmpeg 7.1.5 prints; the first line of each second opens a point. */
const gapLine = (t: string, shortTerm: string) =>
  `[Parsed_ebur128_1 @ 0x1] t: ${t.padEnd(10)} TARGET:-23 LUFS    M:-142.8 S:${shortTerm.padStart(6)}     I:  -9.1 LUFS       LRA:   6.3 LU  FTPK:  -inf dBFS  TPK:  -6.0 dBFS`;
const gapSummary = (integrated = "-9.2", range = "8.8", peak = "-6.0") =>
  `[Parsed_ebur128_1 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         ${integrated} LUFS\n    Threshold: -19.2 LUFS\n\n  Loudness range:\n    LRA:         ${range} LU\n    Threshold: -30.5 LUFS\n\n  True peak:\n    Peak:       ${peak} dBFS\n`;
const gapSilence = [{ startUs: "7000000", endUs: "12500000" }];
test("silent short-term loudness takes the contract floor; any other bad token fails", () => {
  const log = [
    gapLine("9.099979", "-14.3"),
    gapLine("9.999979", "-60.5"),
    gapLine("10.099979", "nan"),
    gapLine("10.199979", "nan"),
    gapLine("11.099979", "-inf"),
    gapLine("12.099979", "-151.3"),
    gapLine("13.099979", "-23.8"),
    gapSummary(),
  ].join("\n");
  assert.deepEqual(parseLoudness(log, 14000000n, gapSilence), {
    loudness: { integratedLufs: -9.2, loudnessRangeLu: 8.8, truePeakDbtp: -6 },
    shortTermLoudness: [
      { atUs: "9099979", lufs: -14.3 },
      { atUs: "10099979", lufs: -200 },
      { atUs: "11099979", lufs: -200 },
      { atUs: "12099979", lufs: -151.3 },
      { atUs: "13099979", lufs: -23.8 },
    ],
  });
  for (const token of [
    ...["NaN", "NAN", "-nan", "nan0", "nan(0x1)", "0nan", "nan,", "null"],
    ...["inf", "+inf", "-INF", "-Infinity", "--inf", "-inf0"],
    ...["1e3", "0x10", "+5", "-", ".5", "-23,1", "101", "-200.1"],
  ])
    assert.throws(
      () =>
        parseLoudness(
          [gapLine("11.099979", token), gapSummary()].join("\n"),
          14000000n,
          gapSilence,
        ),
      /EBU R128 measurement/,
      token,
    );
  // The summary is gated, so a nonfinite value there is never silence. Only the peak has -inf.
  for (const summary of [
    ...["nan", "-nan", "-inf", "inf"].map((value) => gapSummary(value)),
    ...["nan", "-inf", "inf"].map((value) => gapSummary("-9.2", value)),
    ...["nan", "-nan", "inf"].map((value) => gapSummary("-9.2", "8.8", value)),
  ])
    assert.throws(
      () => parseLoudness([gapLine("11.099979", "nan"), summary].join("\n"), 14000000n, gapSilence),
      /EBU R128 measurement/,
      summary,
    );
});
test("nonfinite short-term loudness needs a whole silent window", () => {
  const parse = (lines: string[], ...silence: [number, number][]) =>
    parseLoudness(
      [...lines, gapSummary()].join("\n"),
      1800000000n,
      silence.map(([start, end]) => ({ startUs: String(start), endUs: String(end) })),
    ).shortTermLoudness.map(({ lufs }) => lufs);
  for (const token of ["nan", "-inf"]) {
    // Sound ends at 4 s: the first silent window is stamped with its last sample, just before 7 s.
    assert.deepEqual(parse([gapLine("6.999979", token)], [4000000, 9000000]), [-200]);
    assert.deepEqual(parse([gapLine("8.999979", token)], [4000000, 9000000]), [-200]);
    // FFmpeg 6 prints six significant digits: these windows start at 1234 s and end at 1239 s.
    assert.deepEqual(parse([gapLine("1237", token)], [1234000000, 1239000000]), [-200]);
    assert.deepEqual(parse([gapLine("1239", token)], [1234000000, 1239000000]), [-200]);
    // One measurement too early or too late, so 100 ms of the window is not silent.
    for (const at of ["6.899979", "9.099979"])
      assert.throws(() => parse([gapLine(at, token)], [4000000, 9000000]), /Nonfinite EBU R128/);
    // No silence, silence elsewhere, too short a silence, and two that only cover it together.
    for (const silence of [
      [],
      [[9000000, 14000000]],
      [[5000000, 7900000]],
      [
        [4000000, 6000000],
        [6050000, 9000000],
      ],
    ] as [number, number][][])
      assert.throws(() => parse([gapLine("7.899979", token)], ...silence), /Nonfinite EBU R128/);
    // The stored value of this second is good, but a bad sample spoils a later measurement.
    assert.throws(
      () => parse([gapLine("20.099979", "-23.0"), gapLine("20.199979", token)], [0, 10000000]),
      /Nonfinite EBU R128/,
    );
  }
  // Without the silence of the same decode, no nonfinite value is accepted.
  assert.throws(
    () => parseLoudness([gapLine("8.099979", "nan"), gapSummary()].join("\n"), 14000000n),
    /Nonfinite EBU R128/,
  );
});
function filterGain(b: number[], a: number[], frequency: number): number {
  const omega = (2 * Math.PI * frequency) / 48000;
  const magnitude = (coeffs: number[]) => {
    let re = 0,
      im = 0;
    for (let i = 0; i < coeffs.length; i++) {
      re += coeffs[i]! * Math.cos(omega * i);
      im -= coeffs[i]! * Math.sin(omega * i);
    }
    return re * re + im * im;
  };
  return magnitude(b) / magnitude(a);
}
// Analytical steady-state BS.1770 mono 1kHz 0.1-peak sine reference, fixed before rendering.
const referenceLufs =
  -0.691 +
  10 *
    Math.log10(
      (0.1 ** 2 / 2) *
        filterGain(
          [1.53512485958697, -2.69169618940638, 1.19839281085285],
          [1, -1.69065929318241, 0.73248077421585],
          1000,
        ) *
        filterGain([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], 1000),
    );
test("real FFmpeg calibrated loudness, schema integration, repeatability and known silence", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "audio-analysis-test-"));
  try {
    const tone = wav(10, (n) => 0.1 * Math.sin((2 * Math.PI * 1000 * n) / 48000));
    const filePath = path.join(directory, "tone.wav");
    await writeFile(filePath, tone);
    const input = {
      filePath,
      durationUs: 10000000n,
      sourceSha256: digest(tone),
      inputSha256: digest(tone),
      inputArtifactId: "calibrated-tone",
    };
    const analyzer = new FFmpegAudioAnalyzer();
    const first = await analyzer.analyze(input),
      second = await analyzer.analyze(input);
    assert.deepEqual(first, second);
    const measured = first.data.loudness!.integratedLufs!;
    assert.ok(
      Math.abs(measured - referenceLufs) <= 0.5,
      `reference=${referenceLufs}, measured=${measured}`,
    );
    console.log(
      JSON.stringify({
        REFERENCE_LUFS: referenceLufs,
        MEASURED_LUFS: measured,
        ABS_ERROR_LU: Math.abs(measured - referenceLufs),
      }),
    );
    assert.equal(first.data.energyCurve?.length, 100);
    assert.ok(first.data.shortTermLoudness!.length > 0);
    MediaAnalysisSchema.parse({
      schemaVersion: "1.1.0",
      mediaAssetId: "01900000-0000-7000-8000-000000000001",
      source: { sha256: input.sourceSha256, durationUs: input.durationUs.toString() },
      provenance: { producer: "audio-test", producerVersion: "1" },
      sections: {
        metadata: { status: "not_available" },
        transcript: { status: "not_available" },
        audio: first,
        scenes: { status: "not_available" },
        faces: { status: "not_available" },
        objects: { status: "not_available" },
      },
    });
    const quiet = wav(1, (n) => 0.001 * Math.sin((2 * Math.PI * 1000 * n) / 48000));
    await writeFile(filePath, quiet);
    const quietResult = await analyzer.analyze({
      ...input,
      durationUs: 1000000n,
      inputSha256: digest(quiet),
      sourceSha256: digest(quiet),
    });
    assert.equal(
      quietResult.data.silence!.length,
      0,
      "-60 dB preserves a -60 dBFS peak quiet tone rather than classifying its waveform as silence",
    );
    const mixed = wav(4, (n) =>
      n >= 48000 && n < 144000 ? 0.1 * Math.sin((2 * Math.PI * 1000 * n) / 48000) : 0,
    );
    await writeFile(filePath, mixed);
    const result = await analyzer.analyze({
      ...input,
      durationUs: 4000000n,
      sourceSha256: digest(mixed),
      inputSha256: digest(mixed),
    });
    assert.equal(result.data.silence!.length, 2);
    assert.ok(
      BigInt(result.data.silence![0]!.endUs) >= 999900n &&
        BigInt(result.data.silence![0]!.endUs) <= 1000100n,
    );
    assert.equal(result.data.silence![1]!.endUs, "4000000");
    const scoped = await analyzer.analyze({
      ...input,
      durationUs: 4000000n,
      inputSha256: digest(mixed),
      sourceSha256: digest(mixed),
      scopeStartUs: 30000000n,
      sourceDurationUs: 90000000n,
    });
    assert.equal(scoped.data.silence![0]!.startUs, "30000000");
    assert.equal(scoped.data.silence![1]!.endUs, "34000000");
    assert.equal(scoped.data.energyCurve![0]!.atUs, "30000000");
    await assert.rejects(analyzer.analyze({ ...input, scopeStartUs: -1n }), /scope/);

    await assert.rejects(analyzer.analyze({ ...input, inputSha256: "0".repeat(64) }), /checksum/);
    const silent = wav(1, () => 0);
    await writeFile(filePath, silent);
    const silenceOnly = await analyzer.analyze({
      ...input,
      durationUs: 1000000n,
      inputSha256: digest(silent),
      sourceSha256: digest(silent),
    });
    assert.deepEqual(silenceOnly.data.silence, [{ startUs: "0", endUs: "1000000" }]);
    assert.equal(silenceOnly.data.loudness!.truePeakDbtp, -200);
    for (const [rate, channels] of [
      [16000, 1],
      [48000, 2],
    ] as const) {
      const bytes = wav(1, (n) => 0.1 * Math.sin((2 * Math.PI * 1000 * n) / rate), rate, channels);
      await writeFile(filePath, bytes);
      const output = await analyzer.analyze({
        ...input,
        durationUs: 1000000n,
        inputSha256: digest(bytes),
        sourceSha256: digest(bytes),
      });
      assert.equal(output.data.energyCurve!.length, 10);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("real FFmpeg measures sound around a 6-second gap of digital silence", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "audio-analysis-gap-"));
  try {
    const filePath = path.join(directory, "gap.wav");
    const analyzer = new FFmpegAudioAnalyzer();
    let floored = 0;
    // Whether the rounding error falls below zero depends on the samples, so try three lead-ins.
    for (const lead of [4, 5, 7]) {
      const bytes = wav(lead + 8, (n) =>
        n >= lead * 48000 && n < (lead + 6) * 48000
          ? 0
          : 0.1 * Math.sin((2 * Math.PI * 1000 * n) / 48000),
      );
      await writeFile(filePath, bytes);
      const { data } = await analyzer.analyze({
        filePath,
        durationUs: BigInt(lead + 8) * 1000000n,
        sourceSha256: digest(bytes),
        inputSha256: digest(bytes),
        inputArtifactId: "silent-gap",
      });
      assert.equal(data.silence!.length, 1);
      assert.ok(Math.abs(data.loudness!.integratedLufs! - referenceLufs) <= 0.5);
      // From three seconds into the gap to its end, the 3-second window holds only silence. Select
      // by time: FFmpeg 6 can round a second's last line up into the next second.
      const points = data.shortTermLoudness!.map(({ atUs, lufs }) => ({ at: Number(atUs), lufs }));
      const silent = points.filter(
        ({ at }) => at > (lead + 3.05) * 1000000 && at <= (lead + 6) * 1000000,
      );
      assert.ok(silent.length >= 2 && silent.every(({ lufs }) => lufs >= -200 && lufs < -100));
      assert.ok(points.filter(({ at }) => at < lead * 1000000).at(-1)!.lufs > -30);
      assert.ok(points.at(-1)!.lufs > -30);
      floored += silent.filter(({ lufs }) => lufs === -200).length;
    }
    assert.ok(floored > 0, "FFmpeg printed no nan, so this test no longer covers the defect");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("a NaN sample in a channel outside the mono downmix is refused, not stored as silence", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "audio-analysis-nan-"));
  try {
    const filePath = path.join(directory, "surround.wav");
    const analyze = async (bytes: Buffer) => {
      await writeFile(filePath, bytes);
      return new FFmpegAudioAnalyzer().analyze({
        filePath,
        durationUs: 8000000n,
        sourceSha256: digest(bytes),
        inputSha256: digest(bytes),
        inputArtifactId: "surround",
      });
    };
    for (const [channels, mask, topBackLeft] of [
      [10, 0x2d03f, 8], // 5.1.4
      [12, 0x2d63f, 10], // 7.1.4
    ] as const) {
      // Sound, then silence from 2 s to 7.15 s, then sound again.
      const bytes = withChannelMask(
        wav(
          8,
          (n) => (n >= 96000 && n < 343200 ? 0 : 0.1 * Math.sin((2 * Math.PI * 1000 * n) / 48000)),
          48000,
          channels,
        ),
        mask,
      );
      const { data } = await analyze(bytes);
      assert.equal(data.silence!.length, 1);
      assert.equal(data.shortTermLoudness!.length, 8);
      const sample = (n: number) => bytes.length - (8 * 48000 - n) * channels * 4 + topBackLeft * 4;
      // In the first sound, in the silence, and in the last sound.
      for (const n of [48000, 144000, 350000]) {
        const bad = Buffer.from(bytes);
        bad.writeFloatLE(NaN, sample(n));
        await assert.rejects(analyze(bad), /Nonfinite EBU R128/, `${channels} channels, ${n}`);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
