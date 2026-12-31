/** US-414: the bed that select-music proposes, as the listener hears it. The track is a real one of
 * the starter pack, the tool runs in the real executor, and the mixer of the render worker writes
 * the sound with FFmpeg. Nothing here needs a service. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import {
  Clip,
  Timeline,
  Track,
  applyCommand,
  frameRate,
} from "../../packages/domain/dist/index.js";
import {
  SELECT_MUSIC_TOOL,
  ToolError,
  ToolExecutor,
  ToolRegistry,
  registerMusicSelectionTool,
} from "../../packages/tool-sdk/dist/index.js";
import { MemoryAudit } from "../../packages/tool-sdk/dist/test-support.js";
import { writeAudio } from "../../tools/assets/generate-starter-pack.mjs";
import { MUSIC } from "../../tools/assets/starter-pack.mjs";
import { bedLoop, musicBed } from "../../tools/assets/synth.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const render = createRequire(path.join(root, "workers/render-worker/package.json"));
const media = createRequire(path.join(root, "workers/media-worker/package.json"));
const { mapTimeline } = render("@editagent/composition");
const { renderAudioMix } = render("./dist/infrastructure/audio-mix.js");
const { parseRenderInput } = render("./dist/infrastructure/contract.js");
const { verifyStaged } = render("./dist/infrastructure/verified-assets.js");
const { MUSIC_LOOP_RATE, repeatsCleanly } = media("./dist/application/music-loop.js");
const { SandboxedMusicSampler } = media("./dist/infrastructure/music-sampler.js");
const { SandboxedAssetValidator } = media("./dist/infrastructure/asset-file-validator.js");
const { parseValidationPolicy } = media("./dist/application/validation-policy.js");

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const RATE = 48_000;
const id = (n) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [owner, project, timelineId, picture, speaker, library] = [1, 2, 3, 4, 5, 6].map(id);
const signal = new globalThis.AbortController().signal;
/** Three takes of 8 s of speech, each with 6 s of music alone before and after it. */
const TAKES = [6, 20, 34],
  TAKE = 8,
  END = 48,
  SEPARATION = 15;
const TARGET = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
const us = (seconds) => String(seconds * 1e6);

const work = mkdtempSync(path.join(tmpdir(), "us414-mix-"));
const at = (name) => path.join(work, name);
let track, assets, source, timeline, mix, music;

function ffmpeg(...args) {
  const done = spawnSync(FFMPEG, ["-hide_banner", "-v", "error", "-nostdin", "-y", ...args], {
    maxBuffer: 2 ** 28,
    timeout: 120_000,
  });
  assert.equal(done.status, 0, String(done.stderr));
  return done.stdout;
}
/** Voice is on the left channel and music on the right, so both can be measured in the mix. */
function samples(file, channel) {
  const pan = `pan=mono|c0=${channel}`;
  const raw = ffmpeg("-i", file, "-af", pan, "-ar", String(RATE), "-f", "f32le", "-");
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}
const part = (sound, from, to) => sound.subarray(Math.round(from * RATE), Math.round(to * RATE));
const decibels = (sound) =>
  10 * Math.log10(sound.reduce((sum, x) => sum + x * x, 0) / sound.length + 1e-12);
const level = (sound, from, to) => decibels(part(sound, from, to));
/** 1 for two sounds of the same shape, whatever their levels are. */
function likeness(a, b) {
  assert.equal(a.length, b.length);
  let [ab, aa, bb] = [0, 0, 0];
  for (const [i, x] of a.entries()) {
    ab += x * b[i];
    aa += x * x;
    bb += b[i] * b[i];
  }
  return ab / Math.sqrt(aa * bb);
}
/** The staged name of a file is its content. */
function staged(sourceId, kind, durationUs, name) {
  const file = at(name),
    sha256 = createHash("sha256").update(readFileSync(file)).digest("hex"),
    byteSize = statSync(file).size,
    asset = { sourceId, kind, durationUs, sha256, byteSize, name: sha256 + path.extname(name) };
  renameSync(file, at(asset.name));
  return asset;
}
/** What the tool proposes for a video with three takes, when the registry holds this one track. */
async function select(speech, { rate = frameRate(25n, 1n), only = track } = {}) {
  const video = new Track(
    picture,
    timelineId,
    "video",
    TAKES.map((start, n) => {
      const place = { sourceId: speaker, timelineStartUs: us(start) };
      return new Clip(id(10 + n), picture, "0", us(TAKE), place);
    }),
  );
  const current = new Timeline(timelineId, project, "0", {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: rate,
      durationUs: BigInt(us(END)),
    },
    sources: [{ id: speaker, kind: "video", durationUs: us(TAKE) }],
    tracks: [video],
  });
  const authority = {
    authorize: async ({ resource }) => {
      if (resource.kind === "asset" && resource.id !== speaker) throw new ToolError("denied");
    },
    timeline: async () => current,
  };
  const evidence = {
    music: async () => assert.fail("The bed is no asset of the project"),
    speech: async () => ({
      durationUs: us(TAKE),
      regions: [{ startUs: "0", endUs: us(TAKE) }],
    }),
  };
  const registry = registerMusicSelectionTool(new ToolRegistry(), authority, evidence, {
    tracks: async () => [only],
  });
  const { commands } = await new ToolExecutor(
    registry,
    authority,
    new MemoryAudit(),
  ).executeWithIdentity(
    id(100),
    {
      ...SELECT_MUSIC_TOOL,
      callerId: owner,
      projectId: project,
      resource: { kind: "timeline", id: timelineId },
      input: {
        moods: ["uplifting"],
        minBpm: 100,
        maxBpm: 120,
        voiceGainDb: 0,
        musicGainDb: -6,
        separationDb: SEPARATION,
        attackUs: "100000",
        releaseUs: "300000",
        speech: speech
          ? [{ assetId: speaker, sourceSha256: "a".repeat(64), analysisSha256: "b".repeat(64) }]
          : [],
      },
    },
    "no_run",
  );
  assert.equal(commands.length, 1);
  return applyCommand(current, commands[0]).timeline.toSnapshot();
}
const input = (snapshot) =>
  parseRenderInput({
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    props: {
      background: "#000000",
      captionStyle: { color: "#ffffff", background: "#000000", fontSize: 24, direction: "auto" },
      components: [],
      timeline: snapshot,
    },
    correlationId: "us-414",
  });
let mixes = 0;
async function hear(snapshot, loudness, files = assets) {
  const plan = mapTimeline(input(snapshot)),
    name = await renderAudioMix(plan, files, new Set([speaker, library]), work, signal, loudness),
    // The mixer names a mix by its recipe, which is the same for two tracks with one loop.
    own = at(`mix-${++mixes}.wav`);
  renameSync(at(name), own);
  return own;
}

/** The check that the import makes before it stores a loop. */
const sampler = new SandboxedMusicSampler(parseValidationPolicy({}), FFMPEG);
const clean = (loop, file) => repeatsCleanly(loop, file, signal, sampler);
/** The quietest window between two moments. It can start at every sample. */
function quietest(sound, from, to, seconds = 0.1) {
  const [first, last, width] = [from, to, seconds].map((s) => Math.round(s * RATE));
  let [sum, least] = [0, Infinity];
  for (let n = first; n < last; n++) {
    sum += sound[n] ** 2;
    if (n - first >= width) sum -= sound[n - width] ** 2;
    if (n - first >= width - 1) least = Math.min(least, sum);
  }
  // The running sum can end a rounding error below zero in silence.
  return 10 * Math.log10(Math.max(0, least) / width + 1e-12);
}
const bedClips = ({ tracks, audioMixV1 }) =>
  tracks.find(({ id: trackId }) => trackId === audioMixV1.music.trackId).clips;
/**
 * Renders a bed that repeats and listens to all of its cuts: the last second before each, the first
 * 450 ms after it, and both together. After a cut it has to be the sound at the entry of the clip.
 */
async function checkCuts(t, name, file, only, rate) {
  const snapshot = await select(false, { rate, only }),
    clips = bedClips(snapshot),
    sound = samples(await hear(snapshot, undefined, file.assets), "c1"),
    frame = Number(rate.denominator) / Number(rate.numerator);
  // The sound lasts whole frames, and the last of them can end after the video.
  assert.ok(Math.abs(sound.length - Math.ceil(END / frame - 1e-9) * frame * RATE) < 1);
  assert.ok(clips.length > 2, "it repeats more than once");
  for (const [n, clip] of clips.entries()) {
    if (n === 0) continue;
    const cut = Number(clip.timelineStartUs) / 1e6,
      entry = Number(clip.inPoint) / 1e6,
      exit = Number(clips[n - 1].outPoint) / 1e6,
      late = entry - Number(only.loop.startUs) / 1e6;
    assert.ok(late >= 0 && late < frame + 2e-6);
    assert.ok(Math.abs(exit - Number(only.loop.endUs) / 1e6 - late) < 1e-9);
    const heard = level(sound, cut - 1, cut),
      windows = [0.05, 0.1].flatMap((width) =>
        [
          [cut - 1, cut],
          [cut, cut + 0.45],
          [cut - 1, cut + 0.45],
        ].map(([from, to]) => quietest(sound, from, to, width) - heard),
      ),
      alike = likeness(
        part(sound, cut + 0.005, cut + 1),
        part(file.source, entry + 0.005, entry + 1),
      );
    t.diagnostic(
      `${name}, ${(1 / frame).toFixed(2)} fps, cut ${n} at ${cut} s, ${(late * 1000).toFixed(1)} ms ` +
        `late: ${heard.toFixed(1)} dBFS before it; quietest 50 ms before, after and across ` +
        `${windows
          .slice(0, 3)
          .map((x) => x.toFixed(1))
          .join(", ")} dB, 100 ms ` +
        `${windows
          .slice(3)
          .map((x) => x.toFixed(1))
          .join(", ")} dB; likeness ${alike.toFixed(4)}`,
    );
    // 12 dB is the limit of the import. The two ramps of 5 ms take less than 1 dB of 50 ms.
    for (const x of windows) assert.ok(x > -13, `cut ${n}: ${x} dB`);
    assert.ok(alike > 0.99);
  }
  return sound;
}
const RATES = [frameRate(25n, 1n), frameRate(30000n, 1001n)];

before(
  async () => {
    const { bpm, moods, ...bed } = MUSIC.find(({ name }) => name === "Moving On");
    writeAudio(musicBed({ bpm, seed: 1012, ...bed }), at("bed.m4a"));
    ffmpeg(
      ...["-i", at("bed.m4a"), "-af", "pan=stereo|c0=0*c0|c1=0.5*c0+0.5*c1"],
      ...["-c:a", "aac", "-b:a", "160k", "-f", "ipod", at("right.m4a")],
    );
    ffmpeg(
      ...["-i", path.join(root, "tests/fixtures/asr/en.wav"), "-t", String(TAKE), "-af"],
      ...["aresample=48000,pan=stereo|c0=c0|c1=0*c0", "-c:a", "pcm_s16le", at("voice.wav")],
    );
    // The registry stores what the sandbox measures.
    const { technical } = await new SandboxedAssetValidator(
      parseValidationPolicy({}),
      FFMPEG,
      process.env.FFPROBE_PATH || "ffprobe",
    ).validate("music", at("right.m4a"), signal);
    assert.equal(technical.mimeType, "audio/mp4");
    const loop = bedLoop({ bpm, ...bed });
    track = {
      ...{ assetId: library, durationUs: technical.durationUs, bpm, moods },
      loop: { startUs: BigInt(loop.startUs), endUs: BigInt(loop.endUs) },
    };
    assert.ok(await clean(track.loop, at("right.m4a")), "the import accepts the loop");
    source = samples(at("right.m4a"), "c1");
    assets = [
      staged(speaker, "video", us(TAKE), "voice.wav"),
      staged(library, "audio", String(track.durationUs), "right.m4a"),
    ];
    timeline = await select(true);
    mix = timeline.audioMixV1.music;
    // Without speech nothing lowers the bed, so it can be compared with the track itself.
    music = samples(await hear(await select(false)), "c1");
  },
  { timeout: 120_000 },
);
after(() => rmSync(work, { recursive: true, force: true }));

test("AC1: the bed is exactly as long as the video, and loops without a gap or a lost beat", (t) => {
  const clips = bedClips(timeline),
    loop = (32 * 60) / track.bpm;
  assert.equal(music.length, END * RATE);
  assert.equal(clips.length, 3);
  assert.equal(clips[0].timelineStartUs, "0");
  for (const [n, clip] of clips.entries()) {
    const end = Number(clip.timelineStartUs) + Number(clip.outPoint) - Number(clip.inPoint);
    assert.equal(String(end), clips[n + 1]?.timelineStartUs ?? us(END));
  }
  const least = quietest(music, 2, 42);
  t.diagnostic(`the quietest 100 ms between the fades has ${least.toFixed(1)} dBFS`);
  assert.ok(least > -50);
  // Eight bars are one repetition. In each of them the music is at the place in the track that a
  // player without any seam would be at, also in the first second after the repetition.
  for (const [from, to] of [
    [2, 17],
    [17.2, 18.2],
    [18.2, 34.2],
    [34.4, 35.4],
    [35.4, 43],
  ]) {
    const shift = Math.floor(from / loop) * loop,
      alike = likeness(part(music, from, to), part(source, from - shift, to - shift));
    t.diagnostic(`${from}-${to} s: ${alike.toFixed(4)}`);
    assert.ok(alike > 0.99, `${from}-${to} s: ${alike}`);
    // Control: 10 ms, less than a frame, is already another place in the track.
    const late = part(source, from - shift + 0.01, to - shift + 0.01);
    assert.ok(likeness(part(music, from, to), late) < 0.9);
  }
  for (const n of [1, 2]) {
    const seam = level(music, n * loop - 0.05, n * loop + 0.05),
      gain = level(music, 4, 16) - level(source, 4, 16),
      expected = level(source, loop - 0.05, loop + 0.05) + gain;
    t.diagnostic(`seam ${n}: ${seam.toFixed(1)} dBFS, ${expected.toFixed(1)} without one`);
    assert.ok(Math.abs(seam - expected) < 3);
  }
});

test("QA-414R1-1: the loop of a starter bed has no hole at any cut, at 25 and 30000/1001 fps", async (t) => {
  for (const rate of RATES) await checkCuts(t, "starter bed", { assets, source }, track, rate);
});

/** 24 s of a 443 Hz tone on both channels, silent in one part, as in the probes of the reviews. */
function toneTrack(name, silent) {
  ffmpeg(
    ...["-f", "lavfi", "-i", "aevalsrc=0.2*sin(2*PI*443*t)|0.2*sin(2*PI*443*t):s=48000:d=24"],
    ...[
      "-af",
      `volume=0:enable='${silent}'`,
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-f",
      "ipod",
      at(name),
    ],
  );
  const file = { path: at(name), source: samples(at(name), "c1") };
  file.stage = () => (file.assets = [assets[0], staged(library, "audio", us(24), name)]);
  return file;
}
const TONE = { assetId: library, durationUs: 24_000_000n, bpm: 100, moods: ["uplifting"] };
const [WHOLE, LATER] = [
  { startUs: 0n, endUs: 19_200_000n },
  { startUs: 2_400_000n, endUs: 21_600_000n },
];
const noMatch = (error) => error instanceof ToolError && error.code === "music_no_match";

test("QA-414-2: a track with a silent intro never drops to silence", async (t) => {
  const file = toneTrack("intro.m4a", "lt(t,1)");
  // Nobody checked a loop, so the track is not chosen.
  await assert.rejects(select(false, { only: TONE }), noMatch);
  // The import refuses the loop that the old rule used, eight bars from the start of the file.
  assert.equal(await clean(WHOLE, file.path), false);
  assert.equal(await clean(LATER, file.path), true);
  file.stage();
  for (const rate of RATES) {
    const sound = await checkCuts(t, "after the intro", file, { ...TONE, loop: LATER }, rate);
    if (rate === RATES[0]) assert.equal(sound.length, 2_304_000);
    // From the end of the fade-in to the start of the fade-out.
    const least = quietest(sound, 2, 42, 0.05);
    t.diagnostic(`quietest 50 ms of the bed: ${least.toFixed(1)} dBFS`);
    assert.ok(least > -40);
  }
  const wrong = await select(false, { only: { ...TONE, loop: WHOLE } }),
    dropped = quietest(samples(await hear(wrong, undefined, file.assets), "c1"), 2, 42);
  t.diagnostic(`control, the refused loop: ${dropped.toFixed(1)} dBFS`);
  assert.ok(dropped < -60, "this measurement hears the drop");
});

test("QA-414R1-1: a loop with a silent lead-in to its end is refused", async (t) => {
  const file = toneTrack("lead-in.m4a", "between(t,19,19.199)");
  assert.equal(await clean(WHOLE, file.path), false);
  // So the registry has no loop for it. It is too short for the video, and long enough for another.
  await assert.rejects(select(false, { only: TONE }), noMatch);
  file.stage();
  const refused = await select(false, { only: { ...TONE, loop: WHOLE } }),
    dropped = samples(await hear(refused, undefined, file.assets), "c1"),
    least = quietest(dropped, 19, 19.3);
  t.diagnostic(`control, the refused loop: ${least.toFixed(1)} dBFS before the cut`);
  assert.equal(dropped.length, 2_304_000);
  assert.ok(least < -60, "this measurement hears the drop");
});

test("QA-414R1-1: a rest is accepted inside the music and refused at the cut", async (t) => {
  const beat = 60 / track.bpm,
    [start, end] = [track.loop.startUs, track.loop.endUs].map((x) => Number(x) / 1e6),
    // One beat of silence in all voices, from a beat of the loop.
    rest = (name, from) => {
      const silent = `volume=0:enable='between(t,${from},${from + beat})'`;
      ffmpeg(
        ...["-i", at("bed.m4a"), "-af", `pan=stereo|c0=0*c0|c1=0.5*c0+0.5*c1,${silent}`],
        ...["-c:a", "aac", "-b:a", "160k", "-f", "ipod", at(name)],
      );
      return at(name);
    };
  assert.equal(await clean(track.loop, rest("at-the-end.m4a", end - beat)), false);
  assert.equal(await clean(track.loop, rest("at-the-start.m4a", start)), false);
  const inside = rest("inside.m4a", start + 14 * beat);
  assert.equal(await clean(track.loop, inside), true);
  const file = { source: samples(inside, "c1") };
  file.assets = [assets[0], staged(library, "audio", String(track.durationUs), "inside.m4a")];
  for (const rate of RATES) {
    const sound = await checkCuts(t, "rest inside", file, track, rate),
      least = quietest(sound, 14 * beat, 15 * beat);
    t.diagnostic(`the rest itself: ${least.toFixed(1)} dBFS`);
    assert.ok(least < -60, "the rest stays in the music");
  }
});

test("QA-414R1-1: the import measures the sound that the mixer plays", async () => {
  // Without a lead before the wanted part, the first 20 ms of it are too quiet or silent.
  const width = MUSIC_LOOP_RATE / 50,
    wanted = samples(at(assets[1].name), "c1");
  for (const from of [0, 0.001, 0.5, 2.4, 19.2]) {
    const range = { startUs: BigInt(from * 1e6), lengthUs: 1_000_000n },
      got = await sampler.sample(at(assets[1].name), range, signal);
    assert.equal(got.length, 2 * MUSIC_LOOP_RATE);
    for (let n = 0; n < 5; n++) {
      const right = Float32Array.from({ length: width }, (_, i) => got[2 * (n * width + i) + 1]),
        here = from + n / 50;
      assert.ok(
        Math.abs(decibels(right.map((x) => x / 32768)) - level(wanted, here, here + 0.02)) < 1,
      );
    }
  }
});

test("AC1: the bed fades in from silence and out to silence, on musical lengths", (t) => {
  const beat = 60 / track.bpm,
    [fadeIn, fadeOut] = [Number(mix.fadeInUs) / 1e6, Number(mix.fadeOutUs) / 1e6];
  t.diagnostic(`fades: ${fadeIn} s in, ${fadeOut} s out`);
  assert.ok(Math.abs(fadeIn - 2 * beat) < 0.001);
  // Two bars, or a part of a beat more, so that it starts on a beat.
  assert.ok(fadeOut >= 8 * beat - 0.001 && fadeOut < 9 * beat);
  assert.ok(Math.abs((END - fadeOut) / beat - Math.round((END - fadeOut) / beat)) < 0.001);
  const loop = 32 * beat,
    gain = level(music, 4, 16) - level(source, 4, 16),
    // How much lower the bed is than the same place of the track.
    below = (from, to) => {
      const shift = Math.floor(from / loop) * loop;
      return level(source, from - shift, to - shift) + gain - level(music, from, to);
    };
  assert.ok(level(music, 0, 0.005) < -45, "no abrupt start");
  assert.ok(level(music, END - 0.005, END) < -45, "no abrupt end");
  const start = END - fadeOut,
    steps = [0.1, 0.35, 0.6, 0.85].map((x) =>
      below(start + (x - 0.1) * fadeOut, start + x * fadeOut),
    );
  t.diagnostic(`fade out: ${steps.map((x) => `-${x.toFixed(1)}`).join(", ")} dB`);
  for (const [n, x] of steps.entries()) assert.ok(n === 0 || x > steps[n - 1] + 0.5);
  assert.ok(Math.abs(below(start - 2, start - 0.1)) < 1, "nothing is lower before the fade");
  assert.ok(below(0, fadeIn / 4) > below(fadeIn / 2, fadeIn), "the start rises");
});

test("AC1: under speech the bed stays below the voice, and it returns between the takes", async (t) => {
  assert.deepEqual(mix.ducking.speech[0].regions, [{ startUs: "0", endUs: us(TAKE) }]);
  // The render job checks the files of the bed like every other one.
  assert.deepEqual(await verifyStaged(input(timeline), assets, [], work, signal), {
    assets,
    fonts: [],
  });
  for (const [name, loudness] of [
    ["no target", undefined],
    ["-14 LUFS", TARGET],
  ]) {
    const file = await hear(timeline, loudness);
    ffmpeg("-i", file, "-c:a", "aac", "-b:a", "192k", at("mix.m4a"));
    const [voice, bed] = ["c0", "c1"].map((channel) => samples(at("mix.m4a"), channel));
    const open = [
      [2, 5.5],
      [15, 19.5],
      [29, 33.5],
    ].map(([from, to]) => level(bed, from, to));
    for (const [n, take] of TAKES.entries()) {
      const spoken = level(voice, take, take + TAKE),
        under = level(bed, take, take + TAKE);
      t.diagnostic(
        `${name}, take ${n + 1}: speech ${spoken.toFixed(1)}, music ${under.toFixed(1)} under it ` +
          `and ${open[n].toFixed(1)} before it`,
      );
      assert.ok(spoken - under >= SEPARATION, `only ${spoken - under} dB`);
      assert.ok(open[n] - under > 6, "the bed is audible between the takes");
    }
  }
});
