import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseLoudnessSummary } from "./audio-analysis-parsers.js";
import type { AudioMixPart } from "./audio-mix.js";
import { MixFile } from "./mix-file.js";
import { writeSoundtrack, type SoundtrackRecipe } from "./soundtrack.js";

const RATE = 48000,
  SECONDS = 12,
  SAMPLES = SECONDS * RATE,
  LOUDNESS = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
/** Uneven syllables with pauses on the left channel, a steady chord on the right one. */
const VOICE =
    "aevalsrc='0.03*(sin(2*PI*140*t)+sin(2*PI*420*t)+sin(2*PI*980*t))*pow(max(0,sin(2*PI*1.7*t)),3)" +
    "*(0.3+0.7*gt(mod(t,3),1))*between(t,2,10)|0':s=48000",
  MUSIC = "aevalsrc='0|0.25*(sin(2*PI*220*t)+sin(2*PI*554*t)+sin(2*PI*880*t))':s=48000",
  SPEECH = [{ start: 2 * RATE, end: 10 * RATE }];
const options = () => ({ signal: new AbortController().signal, timeoutMs: 60000 });
const run = async (check: (file: (name: string) => string) => Promise<void>) => {
  const work = await mkdtemp(path.join(tmpdir(), "soundtrack-"));
  try {
    await check((name) => path.join(work, name));
    // Raw mixes are large: nothing but the sources and the results may stay.
    const left = await readdir(work);
    assert.deepEqual(
      left.filter((f) => /\.(raw|voice)\.wav$|trial/.test(f)),
      [],
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};
const lavfi = (file: string, graph: string) =>
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", graph, "-t", String(SECONDS)],
    ...["-c:a", "pcm_s16le", file],
  ]);
const part = (path: string, music = false): AudioMixPart => ({
  path,
  ...{ sourceStart: 0, outputStart: 0, samples: SAMPLES, gain: 1, rampIn: false, rampOut: false },
  ...(music ? { music } : {}),
});
const bed = (separationDb: number): NonNullable<SoundtrackRecipe["music"]> => ({
  fadeInSamples: 0,
  fadeOutSamples: 0,
  ducking: { separationDb, attackSamples: 4800, releaseSamples: 14400, speech: SPEECH },
});
/** Loudness and per-channel levels of the AAC file that a viewer would get. */
function encoded(file: string) {
  const out = file.replace(/wav$/, "m4a");
  execFileSync("ffmpeg", ["-v", "error", "-i", file, "-c:a", "aac", "-b:a", "192k", out]);
  const analyse = (filter: string) =>
    spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", out, "-af", filter, "-f", "null", "-"], {
      encoding: "utf8",
    }).stderr;
  const level = (channel: string, from: number, to: number) =>
    Number(
      /RMS level dB: (-?[\d.]+)/.exec(
        analyse(`pan=mono|c0=${channel},atrim=${from}:${to},astats=measure_perchannel=none`),
      )![1],
    );
  return { ...parseLoudnessSummary(analyse("ebur128=peak=true")), level };
}

test("a normalized soundtrack meets its target and keeps ducked music below the speech", (t) =>
  run(async (file) => {
    lavfi(file("voice.wav"), VOICE);
    lavfi(file("music.wav"), MUSIC);
    for (const separationDb of [12, 20]) {
      const output = file(`${separationDb}.wav`);
      await writeSoundtrack(
        {
          samples: SAMPLES,
          output,
          parts: [part(file("voice.wav")), part(file("music.wav"), true)],
          music: bed(separationDb),
          loudness: LOUDNESS,
        },
        options(),
      );
      const { integratedLufs, truePeakDbtp, level } = encoded(output),
        distance = level("FL", 2, 10) - level("FR", 2, 10);
      t.diagnostic(
        `asked ${separationDb} dB, got ${distance.toFixed(1)}; ${integratedLufs} LUFS, ${truePeakDbtp} dBTP`,
      );
      assert.ok(distance >= separationDb);
      assert.ok(level("FR", 0.5, 1.5) - level("FR", 2, 10) > 3, "the bed comes up again");
      assert.ok(Math.abs(integratedLufs - LOUDNESS.integratedLufs) <= LOUDNESS.toleranceLu);
      assert.ok(truePeakDbtp < LOUDNESS.maxTruePeakDbtp);
    }
  }));

test("music alone, or over a silent voice, is normalized as a whole", () =>
  run(async (file) => {
    lavfi(file("music.wav"), MUSIC);
    lavfi(file("silent.wav"), "anullsrc=r=48000:cl=stereo");
    for (const [name, parts] of [
      ["alone", [part(file("music.wav"), true)]],
      ["silent voice", [part(file("silent.wav")), part(file("music.wav"), true)]],
    ] as const) {
      const output = file(`${name}.wav`);
      await writeSoundtrack(
        { samples: SAMPLES, output, parts, music: bed(12), loudness: LOUDNESS },
        options(),
      );
      const { integratedLufs, truePeakDbtp } = encoded(output);
      assert.ok(Math.abs(integratedLufs - LOUDNESS.integratedLufs) <= 1, `${integratedLufs}`);
      assert.ok(truePeakDbtp < LOUDNESS.maxTruePeakDbtp);
    }
  }));

test("a failed soundtrack leaves no partial files behind", () =>
  run(async (file) => {
    lavfi(file("voice.wav"), VOICE);
    await assert.rejects(
      writeSoundtrack(
        {
          samples: SAMPLES,
          output: file("out.wav"),
          parts: [part(file("voice.wav")), part(file("missing.wav"), true)],
          music: bed(12),
          loudness: LOUDNESS,
        },
        options(),
      ),
    );
  }));

test("the limiter holds its ceiling, moves smoothly and leaves quieter sound alone", () =>
  run(async (file) => {
    const samples = 2 * RATE + 777,
      input = MixFile.create(file("in"), samples, true),
      output = MixFile.create(file("out"), samples, true);
    // Peaks at the start, on both sides of a block border and at the very end.
    const peaks = new Map([
      [0, 2],
      [RATE - 1, -3],
      [RATE, 1.5],
      [samples - 1, 2],
    ]);
    let applied: Float64Array;
    try {
      input.add(0, samples, (n, channel) => (channel ? 0.25 : (peaks.get(n) ?? 0.25)));
      applied = input.limitInto(output, 1, 0.5);
    } finally {
      input.close();
      output.close();
    }
    const pcm = execFileSync(
      "ffmpeg",
      ["-v", "error", "-f", "wav", "-i", file("out"), "-f", "f32le", "pipe:1"],
      { maxBuffer: 1 << 24 },
    );
    assert.equal(pcm.length, samples * 8);
    /** The right channel has no peak, so it shows the gain. */
    const gain = (n: number) => pcm.readFloatLE(n * 8 + 4) / 0.25;
    for (let n = 0; n < samples; n++) {
      assert.ok(Math.abs(pcm.readFloatLE(n * 8)) <= 0.5 + 1e-6, `sample ${n}`);
      if (n) assert.ok(Math.abs(gain(n) - gain(n - 1)) < 0.01, `step at ${n}`);
    }
    assert.ok(gain(RATE - 1) < 0.17 && gain(RATE / 2) > 0.99 && gain(RATE - 300) > 0.99);
    assert.ok(Math.abs(applied[50]! - 1) < 0.01 && applied[RATE / 480]! < 0.5);
  }));
