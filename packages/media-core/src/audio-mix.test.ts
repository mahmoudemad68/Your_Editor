import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeAudioMix, type AudioMixPart, type MusicBedRecipe } from "./audio-mix.js";
import { FfmpegError } from "./ffmpeg-executor.js";

const RATE = 48000;
/** 16-bit stereo WAV from a sample function; the right channel is the inverted left one. */
function wav(samples: number, value: (n: number) => number): Buffer {
  const data = Buffer.alloc(44 + samples * 4);
  data.write("RIFF", 0, "latin1");
  data.writeUInt32LE(36 + samples * 4, 4);
  data.write("WAVEfmt ", 8, "latin1");
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 4, 28);
  data.writeUInt16LE(4, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36, "latin1");
  data.writeUInt32LE(samples * 4, 40);
  for (let n = 0; n < samples; n++) {
    data.writeInt16LE(value(n), 44 + n * 4);
    data.writeInt16LE(-value(n), 46 + n * 4);
  }
  return data;
}
const run = async (
  check: (context: {
    file: (name: string) => string;
    mix: (samples: number, parts: AudioMixPart[], name?: string) => Promise<Buffer>;
  }) => Promise<void>,
) => {
  const work = await mkdtemp(path.join(tmpdir(), "audio-mix-")),
    file = (name: string) => path.join(work, name);
  try {
    await check({
      file,
      mix: async (samples, parts, name = "mix.wav") => {
        await writeAudioMix(
          { samples, parts, output: file(name) },
          { signal: new AbortController().signal, timeoutMs: 20000 },
        );
        return readFile(file(name));
      },
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};
const part = (change: Partial<AudioMixPart> & Pick<AudioMixPart, "path">): AudioMixPart => ({
  sourceStart: 0,
  outputStart: 0,
  samples: 1000,
  gain: 1,
  rampIn: false,
  rampOut: false,
  ...change,
});
const left = (mix: Buffer, n: number) => mix.readInt16LE(44 + n * 4),
  right = (mix: Buffer, n: number) => mix.readInt16LE(46 + n * 4);

test("a mix places source samples exactly, with gain, overlap, clamping and silence", () =>
  run(async ({ file, mix }) => {
    // The value names the sample, so a shift by one is visible.
    await writeFile(
      file("a.wav"),
      wav(20000, (n) => n),
    );
    await writeFile(
      file("b.wav"),
      wav(4000, () => 30000),
    );
    const out = await mix(12000, [
      part({ path: file("a.wav"), sourceStart: 9000, outputStart: 100 }),
      // Backwards and repeated use of one source needs no second decode.
      part({ path: file("a.wav"), sourceStart: 2000, outputStart: 2000, gain: 0.5 }),
      part({ path: file("a.wav"), sourceStart: 10000, outputStart: 4000 }),
      part({ path: file("b.wav"), outputStart: 4000 }),
      // Runs past the end of its source.
      part({ path: file("b.wav"), sourceStart: 3900, outputStart: 6000 }),
    ]);
    assert.equal(out.length, 44 + 12000 * 4);
    assert.equal(out.readUInt32LE(40), 12000 * 4);
    assert.deepEqual([left(out, 99), left(out, 1100)], [0, 0]);
    for (const n of [0, 500, 999]) {
      assert.equal(left(out, 100 + n), 9000 + n);
      assert.equal(right(out, 100 + n), -9000 - n);
      assert.ok(Math.abs(left(out, 2000 + n) - (2000 + n) / 2) <= 1);
      assert.equal(left(out, 4000 + n), 32767);
      assert.equal(right(out, 4000 + n), -32768);
    }
    assert.deepEqual([left(out, 6099), left(out, 6100), left(out, 6999)], [30000, 0, 0]);
    // The file is ordinary PCM for an independent decoder.
    const decoded = execFileSync("ffmpeg", [
      ...["-v", "error", "-i", file("mix.wav"), "-f", "s16le", "pipe:1"],
    ]);
    assert.ok(decoded.equals(out.subarray(44)));
  }));

test("ramps start and end in silence over 5 ms and never overlap in a short part", () =>
  run(async ({ file, mix }) => {
    await writeFile(
      file("a.wav"),
      wav(4000, () => 20000),
    );
    const out = await mix(4000, [
      part({ path: file("a.wav"), rampIn: true, rampOut: true }),
      part({ path: file("a.wav"), outputStart: 1000, samples: 100, rampIn: true, rampOut: true }),
      part({ path: file("a.wav"), outputStart: 2000 }),
      part({ path: file("a.wav"), outputStart: 3500, samples: 1, rampIn: true, rampOut: true }),
    ]);
    assert.equal(left(out, 3500), 0);
    assert.deepEqual([left(out, 0), left(out, 120), left(out, 240)], [0, 10000, 20000]);
    assert.deepEqual([left(out, 759), left(out, 879), left(out, 999)], [20000, 10000, 0]);
    assert.deepEqual([left(out, 1000), left(out, 1050), left(out, 1099)], [0, 19600, 0]);
    // Without ramps the edge is a full step: this is the click the ramps remove.
    assert.deepEqual([left(out, 1999), left(out, 2000)], [0, 20000]);
  }));

test("US-403: two parts that fade over one range keep the level, and hear only themselves", () =>
  run(async ({ file, mix }) => {
    // The value names the sample. The sound outside the parts would be 30000.
    const inside = (n: number, from: number, until: number) =>
      n >= from && n < until ? n - from : 30000;
    await writeFile(
      file("a.wav"),
      wav(9000, (n) => inside(n, 1000, 4000)),
    );
    await writeFile(
      file("b.wav"),
      wav(9000, (n) => inside(n, 5000, 8000)),
    );
    const blend = { start: 2000, end: 4000 },
      // The second part starts 40 samples late, as after a cut between two frames.
      a = part({ path: file("a.wav"), sourceStart: 1000, samples: 3000, fadeOut: blend }),
      b = part({
        ...{ path: file("b.wav"), sourceStart: 5000, outputStart: 3040, samples: 2960 },
        fadeIn: blend,
      });
    const out = await mix(6000, [a, b]);
    for (let n = 0; n < 6000; n++) {
      const share = Math.min(1, Math.max(0, (n - 2000) / 2000)),
        old = n < 3000 ? n : 5999 - n,
        next = n >= 3040 ? n - 3040 : 3039 - n,
        expected = (n < 4000 ? old * (1 - share) : 0) + (n >= 2000 ? next * share : 0);
      assert.ok(Math.abs(left(out, n) - expected) <= 1, `${n}: ${left(out, n)} ${expected}`);
    }
  }));

test("US-403: a crossfade of steady sound has no dip, no click and no clipping; two fades meet in silence", () =>
  run(async ({ file, mix }) => {
    await writeFile(
      file("a.wav"),
      wav(20000, () => 32000),
    );
    const at = (change: Partial<AudioMixPart>) =>
      part({ path: file("a.wav"), samples: 10000, ...change });
    const range = { start: 5200, end: 14800 },
      blended = await mix(20000, [
        at({ fadeOut: range }),
        at({ sourceStart: 10000, outputStart: 10000, fadeIn: range }),
      ]);
    for (let n = 0; n < 20000; n++) assert.ok(Math.abs(left(blended, n) - 32000) <= 1, String(n));
    const dipped = await mix(
      20000,
      [
        at({ fadeOut: { start: 5200, end: 10000 } }),
        at({ outputStart: 10000, fadeIn: { start: 10000, end: 14800 } }),
      ],
      "dip.wav",
    );
    assert.deepEqual(
      [5200, 7600, 10000, 12400, 14800].map((n) => left(dipped, n)),
      [32000, 16000, 0, 16000, 32000],
    );
    for (let n = 1; n < 20000; n++)
      assert.ok(Math.abs(left(dipped, n) - left(dipped, n - 1)) <= 8, String(n));
  }));

test("a mix refuses unsafe or unbounded recipes, an existing file and a cancelled run", () =>
  run(async ({ file, mix }) => {
    await writeFile(
      file("a.wav"),
      wav(4000, () => 1),
    );
    const ok = part({ path: file("a.wav") });
    let n = 0;
    for (const [samples, parts] of [
      [1000, []],
      [0, [ok]],
      [1000.5, [ok]],
      [86400001, [ok]],
      [1000, [{ ...ok, outputStart: 1 }]],
      [1000, [{ ...ok, sourceStart: -1 }]],
      [1000, [{ ...ok, gain: 5 }]],
      [1000, [{ ...ok, gain: Number.NaN }]],
      [1000, [{ ...ok, path: "https://example.test/a.wav" }]],
      // A fade past what the part can fill, over nothing, or on an edge that has a ramp.
      [4000, [{ ...ok, fadeOut: { start: 500, end: 2001 } }]],
      [1000, [{ ...ok, fadeOut: { start: 500, end: 1001 } }]],
      [4000, [{ ...ok, fadeOut: { start: 500, end: 999 } }]],
      [4000, [{ ...ok, fadeOut: { start: 1000, end: 1500 } }]],
      [4000, [{ ...ok, fadeOut: { start: 0.5, end: 1000 } }]],
      [4000, [{ ...ok, outputStart: 1500, fadeIn: { start: 499, end: 2000 } }]],
      [4000, [{ ...ok, fadeIn: { start: -1, end: 500 } }]],
      [4000, [{ ...ok, fadeIn: { start: 0, end: 1001 } }]],
      [4000, [{ ...ok, fadeIn: { start: 500, end: 500 } }]],
      [4000, [{ ...ok, rampOut: true, fadeOut: { start: 500, end: 1000 } }]],
      [4000, [{ ...ok, rampIn: true, fadeIn: { start: 0, end: 500 } }]],
      [1000, [{ ...ok, path: "a.wav" }]],
      [1000, Array.from({ length: 2049 }, () => ok)],
    ] as [number, AudioMixPart[]][])
      await assert.rejects(mix(samples, parts, `bad-${n++}.wav`));
    await mix(1000, [ok]);
    await assert.rejects(mix(1000, [ok]), /EEXIST/);
    const stop = new AbortController();
    stop.abort();
    await assert.rejects(
      writeAudioMix(
        { samples: 1000, parts: [ok], output: file("late.wav") },
        { signal: stop.signal, timeoutMs: 1000 },
      ),
      (error) => error instanceof FfmpegError && error.code === "cancelled",
    );
  }));

/** 16-bit stereo WAV with separate channels, full scale 1. */
function stereo(samples: number, value: (n: number) => readonly [number, number]): Buffer {
  const data = wav(samples, () => 0);
  for (let n = 0; n < samples; n++)
    value(n).forEach((v, channel) =>
      data.writeInt16LE(Math.round(v * 32767), 44 + n * 4 + channel * 2),
    );
  return data;
}
/** Mean level of one channel over [from, to) in dBFS. */
function level(mix: Buffer, channel: 0 | 1, from: number, to: number): number {
  let sum = 0;
  for (let n = from; n < to; n++) sum += (mix.readInt16LE(44 + n * 4 + channel * 2) / 32768) ** 2;
  return 10 * Math.log10(sum / (to - from));
}
const tone = (n: number, hz: number, peak: number) =>
  peak * Math.sin((2 * Math.PI * hz * n) / RATE);
/** Speech on the left channel from 2 s to 4 s and 6 s to 7 s, music on the right one, 10 s. */
const LENGTH = 10 * RATE,
  SPEECH = [
    { start: 2 * RATE, end: 4 * RATE },
    { start: 6 * RATE, end: 7 * RATE },
  ];
async function ducked(
  file: (name: string) => string,
  change: Partial<MusicBedRecipe>,
  voice = 0.1,
  music = 0.5,
): Promise<Buffer> {
  await writeFile(
    file("voice.wav"),
    stereo(LENGTH, (n) => [
      SPEECH.some((s) => n >= s.start && n < s.end) ? tone(n, 300, voice) : 0,
      0,
    ]),
  );
  await writeFile(
    file("music.wav"),
    stereo(LENGTH, (n) => [0, tone(n, 1000, music)]),
  );
  const name = `${crypto.randomUUID()}.wav`;
  await writeAudioMix(
    {
      samples: LENGTH,
      output: file(name),
      parts: [
        // The bed comes first in the list: the writer still measures it against the voice.
        part({ path: file("music.wav"), samples: LENGTH, music: true }),
        part({ path: file("voice.wav"), samples: LENGTH }),
      ],
      music: {
        fadeInSamples: 0,
        fadeOutSamples: 0,
        ducking: {
          separationDb: 12,
          attackSamples: RATE / 10,
          releaseSamples: RATE / 2,
          speech: SPEECH,
        },
        ...change,
      },
    },
    { signal: new AbortController().signal, timeoutMs: 20000 },
  );
  return readFile(file(name));
}

test("ducking keeps music at least the separation below speech, whatever the levels are", () =>
  run(async ({ file }) => {
    for (const [voice, music, separationDb] of [
      [0.1, 0.5, 12],
      [0.02, 0.9, 20],
      [0.4, 0.4, 12],
    ] as const) {
      const out = await ducked(
        file,
        { ducking: { separationDb, attackSamples: 4800, releaseSamples: 24000, speech: SPEECH } },
        voice,
        music,
      );
      for (const { start, end } of SPEECH) {
        const distance = level(out, 0, start, end) - level(out, 1, start, end);
        assert.ok(
          distance >= separationDb && distance < separationDb + 1.5,
          `${distance} dB for ${separationDb}`,
        );
      }
      // Away from speech the bed has its own level.
      const own = 20 * Math.log10(music) - 3.01;
      assert.ok(Math.abs(level(out, 1, 0, RATE) - own) < 0.1);
      assert.ok(Math.abs(level(out, 1, 8 * RATE, 9 * RATE) - own) < 0.1);
    }
  }));

test("ducking falls over the attack, is down at the first word and rises over the release", () =>
  run(async ({ file }) => {
    const out = await ducked(file, {}),
      ms = (from: number, to: number) => level(out, 1, (from * RATE) / 1000, (to * RATE) / 1000),
      open = ms(0, 1000),
      down = ms(2500, 3500);
    assert.ok(Math.abs(ms(1850, 1895) - open) < 0.2);
    assert.ok(ms(1945, 1955) < open - 5 && ms(1945, 1955) > down + 5);
    assert.ok(Math.abs(ms(2000, 2010) - down) < 0.2);
    assert.ok(Math.abs(ms(3990, 4000) - down) < 0.2);
    assert.ok(ms(4245, 4255) < open - 5 && ms(4245, 4255) > down + 5);
    assert.ok(Math.abs(ms(4510, 4600) - open) < 0.2);
  }));

test("every speech range keeps its own distance, and close ones do not let the music up", () =>
  run(async ({ file }) => {
    // A loud voice, a quiet one right behind it, and the quiet one again after a short pause.
    const ms = (value: number) => (value * RATE) / 1000,
      speech = [
        { start: ms(1000), end: ms(2000), peak: 0.4 },
        { start: ms(2000), end: ms(3000), peak: 0.05 },
        { start: ms(3300), end: ms(4000), peak: 0.05 },
        { start: ms(6000), end: ms(7000), peak: 0.4, separationDb: 20 },
      ];
    await writeFile(
      file("voices.wav"),
      stereo(LENGTH, (n) => [
        tone(n, 300, speech.find((s) => n >= s.start && n < s.end)?.peak ?? 0),
        0,
      ]),
    );
    await writeFile(
      file("bed.wav"),
      stereo(LENGTH, (n) => [0, tone(n, 1000, 0.5)]),
    );
    await writeAudioMix(
      {
        samples: LENGTH,
        output: file("close.wav"),
        parts: [
          part({ path: file("voices.wav"), samples: LENGTH }),
          part({ path: file("bed.wav"), samples: LENGTH, music: true }),
        ],
        music: {
          fadeInSamples: 0,
          fadeOutSamples: 0,
          ducking: {
            separationDb: 12,
            attackSamples: ms(100),
            releaseSamples: ms(400),
            speech: speech.map(({ peak: _, ...range }) => range),
          },
        },
      },
      { signal: new AbortController().signal, timeoutMs: 20000 },
    );
    const out = await readFile(file("close.wav")),
      distances = speech.map((s) => level(out, 0, s.start, s.end) - level(out, 1, s.start, s.end));
    // The first range also holds the attack towards the quiet voice behind it.
    assert.ok(
      distances.every((d, i) => {
        const wanted = speech[i]!.separationDb ?? 12;
        return d >= wanted && d < wanted + 2;
      }),
      String(distances),
    );
    const quiet = level(out, 1, ms(2100), ms(2900));
    assert.ok(Math.abs(level(out, 1, ms(3000), ms(3300)) - quiet) < 0.2);
  }));

test("music that is quiet enough and speech that is not audible change nothing", () =>
  run(async ({ file }) => {
    const plain = await ducked(file, { ducking: null }, 0.5, 0.05);
    assert.ok((await ducked(file, {}, 0.5, 0.05)).equals(plain));
    const silent = await ducked(file, { ducking: null }, 0, 0.5);
    assert.ok((await ducked(file, {}, 0, 0.5)).equals(silent));
  }));

test("fades cover the ends of the whole bed, across its repetitions", () =>
  run(async ({ file }) => {
    await writeFile(
      file("a.wav"),
      stereo(10000, () => [0.5, 0.5]),
    );
    const repeat = [0, 1, 2].map((n) =>
      part({ path: file("a.wav"), samples: 10000, outputStart: 5000 + n * 10000, music: true }),
    );
    await writeAudioMix(
      {
        samples: 40000,
        parts: repeat,
        output: file("faded.wav"),
        music: { fadeInSamples: 12000, fadeOutSamples: 8000, ducking: null },
      },
      { signal: new AbortController().signal, timeoutMs: 20000 },
    );
    const out = await readFile(file("faded.wav")),
      at = (n: number) => left(out, n) / 16384;
    for (const [n, expected] of [
      [4999, 0],
      [5000, 0],
      [11000, 0.5],
      [17000, 1],
      [26000, 1],
      [30999, 0.5],
      [34999, 0],
      [35000, 0],
    ] as const)
      assert.ok(Math.abs(at(n) - expected) < 0.01, `${n}: ${at(n)}`);
  }));

test("a float mix keeps what 16 bits would clip", () =>
  run(async ({ file }) => {
    await writeFile(
      file("a.wav"),
      stereo(4000, () => [0.9, 0.9]),
    );
    await writeAudioMix(
      {
        samples: 4000,
        float: true,
        output: file("float.wav"),
        parts: [
          part({ path: file("a.wav"), samples: 4000 }),
          part({ path: file("a.wav"), samples: 4000 }),
        ],
      },
      { signal: new AbortController().signal, timeoutMs: 20000 },
    );
    const decoded = execFileSync("ffmpeg", [
      ...["-v", "error", "-i", file("float.wav"), "-f", "f32le", "pipe:1"],
    ]);
    assert.equal(decoded.length, 4000 * 8);
    assert.ok(Math.abs(decoded.readFloatLE(2000 * 8) - 1.8) < 0.001);
  }));

test("a bed refuses unbounded or unordered settings", () =>
  run(async ({ file }) => {
    const ducking = { separationDb: 12, attackSamples: 480, releaseSamples: 480 };
    for (const change of [
      { fadeInSamples: -1 },
      { fadeOutSamples: 1.5 },
      { ducking: { ...ducking, speech: [{ start: 5, end: 5 }] } },
      { ducking: { ...ducking, speech: [{ start: 0, end: LENGTH + 1 }] } },
      { ducking: { ...ducking, speech: [...SPEECH].reverse() } },
      { ducking: { ...ducking, separationDb: Number.NaN, speech: SPEECH } },
      { ducking: { ...ducking, attackSamples: 0, speech: SPEECH } },
      { ducking: { ...ducking, speech: [{ ...SPEECH[0]!, separationDb: 61 }] } },
    ])
      await assert.rejects(ducked(file, change));
    await assert.rejects(
      writeAudioMix(
        { samples: 1000, parts: [part({ path: file("a"), music: true })], output: file("o") },
        { signal: new AbortController().signal, timeoutMs: 1000 },
      ),
      /settings of their bed/,
    );
  }));
