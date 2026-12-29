import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseLoudnessSummary } from "./audio-analysis-parsers.js";
import { writeAudioMix } from "./audio-mix.js";
import { buildLoudnessPassArgs, levelProgramme, normalizeLoudness } from "./loudness-normalizer.js";

const RATE = 48000,
  TARGET = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
/** A lavfi source as the float mix that the writer makes. */
async function source(file: string, graph: string, seconds: number): Promise<void> {
  const pcm = `${file}.f32.wav`,
    samples = seconds * RATE;
  execFileSync("ffmpeg", [
    ...["-v", "error", "-f", "lavfi", "-i", graph, "-t", String(seconds)],
    ...["-ar", "48000", "-ac", "2", "-c:a", "pcm_f32le", "-y", pcm],
  ]);
  await writeAudioMix(
    {
      samples,
      output: file,
      float: true,
      parts: [
        {
          path: pcm,
          ...{ sourceStart: 0, outputStart: 0, samples, gain: 1, rampIn: false, rampOut: false },
        },
      ],
    },
    options(),
  );
}
/** Measured by a separate FFmpeg run, not by the code under test. */
function measure(file: string) {
  const { stderr } = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"],
    { encoding: "utf8" },
  );
  return parseLoudnessSummary(stderr);
}
const samplesOf = (file: string) =>
  execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "s16le", "pipe:1"], {
    maxBuffer: 1 << 28,
  }).length / 4;
/** Syllables: a buzz with silent gaps and high peaks, far from the -14 LUFS it has to reach. */
const SYLLABLES =
  "aevalsrc='0.08*(sin(2*PI*140*t)+sin(2*PI*280*t)+sin(2*PI*420*t)+sin(2*PI*980*t))" +
  "*pow(max(0,sin(2*PI*1.7*t)),2)*(0.4+0.6*gt(mod(t,3),1))':s=48000";

const run = async (check: (file: (name: string) => string) => Promise<void>) => {
  const work = await mkdtemp(path.join(tmpdir(), "loudness-"));
  try {
    await check((name) => path.join(work, name));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};
const options = () => ({ signal: new AbortController().signal, timeoutMs: 60000 });

/** Both ways to a target start from a float mix, which they may change. */
const ways = { normalizeLoudness, levelProgramme };
for (const [way, apply] of Object.entries(ways))
  test(`${way} reaches the target from quiet, loud, clipped and short programmes`, (t) =>
    run(async (file) => {
      for (const [name, graph, seconds] of [
        ["syllables", SYLLABLES, 12],
        ["quiet", "sine=440:sample_rate=48000,volume=-30dB", 8],
        ["over full scale", "sine=440:sample_rate=48000,volume=30dB", 8],
        ["shorter than the limiter window", SYLLABLES, 2],
      ] as const) {
        const input = file(`${name}.in.wav`),
          output = file(`${name}.wav`),
          samples = seconds * RATE;
        await source(input, graph, seconds);
        await apply({ input, output, samples, ...TARGET }, options());
        assert.equal(samplesOf(output), samples);
        const encoded = file(`${name}.m4a`);
        execFileSync("ffmpeg", [
          ...["-v", "error", "-i", output, "-c:a", "aac", "-b:a", "192k", encoded],
        ]);
        const { integratedLufs, truePeakDbtp } = measure(encoded);
        t.diagnostic(`${name}: ${integratedLufs} LUFS, ${truePeakDbtp} dBTP`);
        assert.ok(Math.abs(integratedLufs - TARGET.integratedLufs) <= 0.7);
        assert.ok(truePeakDbtp < TARGET.maxTruePeakDbtp);
      }
    }));

test("a programme with no loudness to correct keeps its level and length", () =>
  run(async (file) => {
    for (const [name, graph, seconds] of [
      ["silence", "anullsrc=r=48000:cl=stereo", 5],
      ["blip", "sine=440:sample_rate=48000", 0.25],
    ] as const) {
      const input = file(`${name}.in.wav`),
        output = file(`${name}.wav`),
        samples = seconds * RATE;
      await source(input, graph, seconds);
      assert.equal(
        await normalizeLoudness({ input, output, samples, ...TARGET }, options()),
        false,
      );
      assert.equal(samplesOf(output), samples);
      assert.ok(Math.abs(measure(output).truePeakDbtp - measure(input).truePeakDbtp) < 0.2);
    }
  }));

test("the second pass gets the measured values, and every argument is bounded", () => {
  const files = { input: "/work/in.wav", output: "/work/out.wav", samples: 10 * RATE },
    settings = { targetLufs: -14, truePeakDb: -2, loudnessRange: 20 };
  const first = buildLoudnessPassArgs(files, settings);
  assert.ok(first.at(-1) === "-" && !first.includes("/work/out.wav"));
  assert.ok(first.some((a) => a.startsWith("loudnorm=") && !a.includes("measured_I")));
  const second = buildLoudnessPassArgs(files, {
    ...settings,
    measured: {
      integrated: -23.1,
      peak: -4.2,
      range: 6.5,
      threshold: -33.4,
      offset: 0.3,
    },
  }).join(" ");
  for (const value of ["measured_I=-23.1", "measured_TP=-4.2", "measured_LRA=6.5", "offset=0.3"])
    assert.ok(second.includes(value), `${value} in ${second}`);
  assert.ok(second.includes(`atrim=end_sample=${10 * RATE}`));
  for (const bad of [
    { ...files, input: "https://example.test/a.wav" },
    { ...files, output: "-out.wav" },
    { ...files, samples: 0 },
    { ...files, samples: 1800 * RATE + 1 },
  ])
    assert.throws(() => buildLoudnessPassArgs(bad, null));
  assert.throws(() => buildLoudnessPassArgs(files, { ...settings, targetLufs: Number.NaN }));
});

test("normalization refuses its own input as output and stops when cancelled", () =>
  run(async (file) => {
    const input = file("a.wav");
    await source(input, SYLLABLES, 5);
    const recipe = { input, output: file("b.wav"), samples: 5 * RATE, ...TARGET };
    await assert.rejects(normalizeLoudness({ ...recipe, output: input }, options()), /own output/);
    await assert.rejects(normalizeLoudness({ ...recipe, toleranceLu: 0 }, options()));
    await assert.rejects(
      normalizeLoudness(recipe, { signal: AbortSignal.abort(), timeoutMs: 1000 }),
    );
  }));
