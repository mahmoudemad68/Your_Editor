import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseLoudnessSummary } from "./audio-analysis-parsers.js";
import type { AudioMixPart } from "./audio-mix.js";
import { MixFile } from "./mix-file.js";
import { MusicDistanceError, writeSoundtrack, type SoundtrackRecipe } from "./soundtrack.js";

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

/** Mixes a voice and music under it, encodes the result and checks AC1. */
async function mixed(
  file: (name: string) => string,
  change: Partial<SoundtrackRecipe> & {
    readonly voicePart?: Partial<AudioMixPart>;
    readonly more?: readonly AudioMixPart[];
  } = {},
) {
  const { voicePart, more = [], ...recipe } = change,
    output = file(`${crypto.randomUUID()}.wav`),
    voiceGain = 10 ** ((recipe.voiceGainDb ?? 0) / 20);
  await writeSoundtrack(
    {
      samples: SAMPLES,
      output,
      parts: [
        { ...part(file("voice.wav")), gain: voiceGain, ownGain: 1, ...voicePart },
        ...more,
        part(file("music.wav"), true),
      ],
      music: bed(12),
      loudness: LOUDNESS,
      ...recipe,
    },
    options(),
  );
  const sound = encoded(output),
    { integratedLufs, truePeakDbtp } = sound,
    goal = recipe.loudness ?? LOUDNESS;
  assert.ok(
    Math.abs(integratedLufs - goal.integratedLufs) <= goal.toleranceLu,
    `${integratedLufs}`,
  );
  assert.ok(truePeakDbtp < goal.maxTruePeakDbtp);
  return sound;
}
const FIXTURES = path.join(__dirname, "../../../tests/fixtures/asr");
/** Speech in seconds, and a level of the music at which the corrections used to run out. */
const DYNAMIC_SPEECH = [
  {
    name: "en",
    bedDb: -14,
    regions: [
      [0, 0.96],
      [1.2, 1.56],
      [2.4, 3.39],
      [3.93, 5.49],
      [5.67, 6.15],
      [6.33, 6.63],
    ],
  },
  {
    name: "ar",
    bedDb: -14,
    regions: [
      [0, 0.15],
      [1.14, 4.53],
      [5.1, 5.73],
      [6.39, 6.93],
    ],
  },
] as const;
const PULSES = "(exp(-40*mod(t,0.5))*0.7+0.02)*sin(2*PI*300*t)*between(t,1,6)";

test("a quiet recording is brought up like any other, and only silence loses to the music", (t) =>
  run(async (file) => {
    lavfi(file("music.wav"), MUSIC);
    // 16 bits would turn the quietest of these voices into noise.
    const voice = (gain: number) =>
      execFileSync("ffmpeg", [
        ...["-v", "error", "-y", "-f", "lavfi", "-i", VOICE.replace("0.03", String(gain))],
        ...["-t", String(SECONDS), "-c:a", "pcm_f32le", file("voice.wav")],
      ]);
    // About -58, -61 and -66 LUFS: on both sides of -60, where the voice used to disappear.
    for (const gain of [0.003, 0.0018, 0.001]) {
      voice(gain);
      const { level } = await mixed(file),
        speech = level("FL", 2, 10),
        music = level("FR", 2, 10);
      t.diagnostic(`voice at ${gain}: speech ${speech}, music ${music} dBFS`);
      assert.ok(speech > -20, `speech at ${speech} dBFS`);
      assert.ok(speech - music >= 12, `only ${speech - music} dB`);
    }
    // The same voice turned down by the creator stays down.
    voice(0.3);
    const { level } = await mixed(file, { voicePart: { ownGain: 0.005, gain: 0.005 } });
    assert.ok(level("FL", 2, 10) < -50 && level("FR", 2, 10) > -20);
  }));

test("a clip that was turned down stays down next to a silent clip and a quiet recording", (t) =>
  run(async (file) => {
    lavfi(file("music.wav"), MUSIC);
    lavfi(file("voice.wav"), VOICE.replace("0.03", "0.3"));
    lavfi(file("silent.wav"), "anullsrc=r=48000:cl=stereo");
    const float = (name: string, graph: string) =>
      execFileSync("ffmpeg", [
        ...["-v", "error", "-f", "lavfi", "-i", graph, "-t", String(SECONDS)],
        ...["-c:a", "pcm_f32le", file(name)],
      ]);
    // Noise at about -85 LUFS, and the voice of a quiet recording at about -61 LUFS.
    float("hiss.wav", "aevalsrc='0.0002*(random(0)-0.5)|0':s=48000");
    float("quiet.wav", VOICE.replace("0.03", "0.0018"));
    const voicePart = { ownGain: 0.005, gain: 0.005 };
    for (const name of ["silent.wav", "hiss.wav"]) {
      const { level } = await mixed(file, { voicePart, more: [part(file(name))] }),
        speech = level("FL", 2, 10),
        music = level("FR", 2, 10);
      t.diagnostic(`next to ${name}: speech ${speech}, music ${music} dBFS`);
      assert.ok(speech < -50 && music > -20, `speech at ${speech}, music at ${music} dBFS`);
    }
    // Next to a quiet recording, only the recording comes up. Each has one half of the timeline.
    const half = SAMPLES / 2,
      quiet = { ...part(file("quiet.wav")), samples: half, outputStart: half, sourceStart: half },
      { level } = await mixed(file, { voicePart: { ...voicePart, samples: half }, more: [quiet] }),
      down = level("FL", 2, 6),
      speech = level("FL", 6, 10),
      music = level("FR", 6, 10);
    t.diagnostic(`quiet recording ${speech}, music ${music}, clip turned down ${down} dBFS`);
    assert.ok(speech > -20 && speech - music >= 12, `speech at ${speech}, music at ${music} dBFS`);
    assert.ok(down < -50, `the clip that was turned down is at ${down} dBFS`);
  }));

test("a voice gain is a balance: it moves the music and never the speech", (t) =>
  run(async (file) => {
    lavfi(file("voice.wav"), VOICE);
    // About -33 LUFS, so there is room to raise it.
    lavfi(file("music.wav"), MUSIC.replace("0.25", "0.025"));
    const at = async (voiceGainDb: number) => {
      const { level } = await mixed(file, { voiceGainDb }),
        speech = level("FL", 2, 10),
        under = level("FR", 2, 10),
        open = level("FR", 0.5, 1.5);
      t.diagnostic(`${voiceGainDb} dB: speech ${speech}, music ${under} under it, ${open} alone`);
      assert.ok(speech > -20, `${voiceGainDb} dB: speech at ${speech} dBFS`);
      assert.ok(speech - under >= 12, `${voiceGainDb} dB: only ${speech - under} dB`);
      return open - speech;
    };
    const none = await at(0);
    for (const gain of [12, 5])
      assert.ok(Math.abs((await at(gain)) - none + gain) < 1, `${gain} dB is not the balance`);
    // Louder music needs a larger last gain, and the limiter then takes a little from the speech.
    const raised = (await at(-10)) - none;
    assert.ok(raised > 9 && raised < 14, `-10 dB raised the music by ${raised} dB`);
    // Far below, the music is as loud as the speech and no louder.
    const most = await at(-22);
    assert.ok(most - none > 15 && most < 4, `${most} dB above the speech`);
    assert.ok(Math.abs((await at(-60)) - most) < 0.5);
  }));

test("music goes down under faint speech that only the last gain makes audible", (t) =>
  run(async (file) => {
    const speech = [
      { start: RATE, end: 6 * RATE },
      { start: 8 * RATE, end: 10 * RATE },
    ];
    // The second voice is just below -60 dBFS after loudnorm and above it in the finished mix.
    execFileSync("ffmpeg", [
      ...["-v", "error", "-f", "lavfi", "-i"],
      `aevalsrc='${PULSES}+0.00005*sin(2*PI*300*t)*between(t,8,10)|0':s=48000`,
      ...["-t", String(SECONDS), "-c:a", "pcm_f32le", file("voice.wav")],
    ]);
    lavfi(file("music.wav"), "aevalsrc='0|0.1*sin(2*PI*220*t)':s=48000");
    const { level } = await mixed(file, {
      music: { ...bed(12), ducking: { ...bed(12).ducking!, speech } },
      loudness: { ...LOUDNESS, integratedLufs: -7, toleranceLu: 3 },
    });
    for (const [from, to] of [
      [1, 6],
      [8, 10],
    ] as const) {
      const distance = level("FL", from, to) - level("FR", from, to);
      t.diagnostic(`speech ${level("FL", from, to)} dBFS, music ${distance.toFixed(1)} dB below`);
      assert.ok(distance >= 12, `only ${distance} dB`);
    }
  }));

test("dynamic speech over music that is almost quiet enough still gets its distance", (t) =>
  run(async (file) => {
    // The limiter lowers this speech by several decibels more than the music. The music is already
    // further below the speech than asked, so a correction has to start from the real distance.
    const sound = (name: string, inputs: readonly string[], filter: string) =>
      execFileSync("ffmpeg", [
        ...["-v", "error", "-y", ...inputs, "-af", filter, "-t", String(SECONDS)],
        ...["-c:a", "pcm_f32le", file(name)],
      ]);
    const samples = 7 * RATE,
      pink = "anoisesrc=color=pink:amplitude=0.6:sample_rate=48000:seed=7";
    sound("music.wav", ["-f", "lavfi", "-i", pink], "pan=stereo|c0=0*c0|c1=c0");
    for (const { name, bedDb, regions } of DYNAMIC_SPEECH) {
      sound(
        "voice.wav",
        ["-i", path.join(FIXTURES, `${name}.wav`)],
        "compand=attacks=0.002:decays=0.05:points=-80/-110|-40/-55|-20/-20|0/8," +
          "aresample=48000,pan=stereo|c0=c0|c1=0*c0",
      );
      const speech = regions.map(([start, end]) => ({
          start: Math.round(start * RATE),
          end: Math.round(end * RATE),
        })),
        { level } = await mixed(file, {
          samples,
          parts: [
            { ...part(file("voice.wav")), samples },
            { ...part(file("music.wav"), true), samples, gain: 10 ** (bedDb / 20) },
          ],
          music: { ...bed(12), ducking: { ...bed(12).ducking!, speech } },
          loudness: { ...LOUDNESS, maxTruePeakDbtp: -1.5 },
        });
      const least = Math.min(...regions.map(([a, b]) => level("FL", a, b) - level("FR", a, b)));
      t.diagnostic(`${name}, bed at ${bedDb} dB: music at least ${least.toFixed(1)} dB below`);
      assert.ok(least >= 12, `${name}: only ${least} dB`);
    }
  }));

test("music that stays too loud after every correction is an error", () =>
  run(async (file) => {
    lavfi(file("voice.wav"), `aevalsrc='${PULSES}|0':s=48000`);
    lavfi(file("music.wav"), MUSIC);
    // The limiter takes the peaks of this voice down, and no distance above 60 dB can make up.
    const speech = [{ start: RATE, end: 6 * RATE }],
      asking = (separationDb: number) =>
        writeSoundtrack(
          {
            samples: SAMPLES,
            output: file(`${separationDb}.wav`),
            parts: [part(file("voice.wav")), part(file("music.wav"), true)],
            music: { ...bed(60), ducking: { ...bed(60).ducking!, separationDb, speech } },
            loudness: { ...LOUDNESS, integratedLufs: -5 },
          },
          options(),
        );
    await assert.rejects(
      asking(60),
      (e) => e instanceof MusicDistanceError && e.missingDb > 0 && e.missingDb < 1,
    );
    // Here only the allowance for the encoder is missing, which is no reason to fail.
    await asking(59.4);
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
