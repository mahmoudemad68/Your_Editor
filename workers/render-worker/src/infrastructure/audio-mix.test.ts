import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AudioMixV1, LoudnessTarget } from "@editagent/domain";
import { BUNDLED_FONTS, readBundledFont } from "@editagent/font-core";
import { MusicDistanceError, parseLoudnessSummary } from "@editagent/media-core";
import type { ResolvedFont, TimelineInput, VerifiedAsset } from "../application/ports.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { projectFontIds } from "../application/render-text.js";
import { renderEngine } from "../application/strategy-selection.js";
import { timelineAudio } from "../application/timeline-audio.js";
import { mapTimeline } from "../application/timeline-mapping.js";
import { fitWorkspace } from "./asset-staging.js";
import { musicDistanceFailure, renderAudioMix } from "./audio-mix.js";
import { parseRenderInput } from "./contract.js";
import { renderFfmpegCut } from "./ffmpeg-render.js";
import { assertLoudnessTarget } from "./output-loudness.js";
import { validateOutput } from "./probe-output.js";
import { fileSha } from "./storage.js";
import { planTextFaces } from "./text-faces.js";
import { timelineFixture } from "./timeline-mapping.test.js";
import { MAX_STAGED_BYTES, stagedBytes, verifyStaged } from "./verified-assets.js";

const uuid = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const VOICE = timelineFixture().props.timeline.sources[0]!.id,
  MUSIC = uuid(800),
  BED = uuid(801),
  FONT = uuid(802);
const TARGET: LoudnessTarget = { integratedLufs: -14, toleranceLu: 1, maxTruePeakDbtp: -1 };
const FIXTURES = path.join(__dirname, "../../../../tests/fixtures/asr");
const mix = (regions: readonly (readonly [number, number])[]): AudioMixV1 => ({
  schemaVersion: "1.0.0",
  voiceGainDb: 6,
  music: {
    trackId: BED,
    gainDb: -6,
    fadeInUs: "500000",
    fadeOutUs: "1000000",
    ducking: {
      separationDb: 18,
      attackUs: "100000",
      releaseUs: "300000",
      speech: [
        {
          assetId: VOICE,
          sourceSha256: "a".repeat(64),
          documentSha256: "b".repeat(64),
          regions: regions.map(([a, b]) => ({ startUs: String(a), endUs: String(b) })),
        },
      ],
    },
  },
});
/** Voice clips as [timeline start, source start, length] in ms, and a bed under all of them. */
function input(
  spans: readonly (readonly [number, number, number])[],
  regions: readonly (readonly [number, number])[] | null,
): TimelineInput {
  const value = structuredClone(timelineFixture()),
    timeline = value.props.timeline,
    track = timeline.tracks[0]!,
    model = track.clips[0]!,
    end = Math.max(...spans.map(([at, , length]) => at + length)) * 1000;
  timeline.composition.durationUs = String(end);
  timeline.sources[0]!.durationUs = "60000000";
  track.transitions = [];
  track.clips = spans.map(([at, from, length], i) => ({
    ...model,
    id: uuid(1000 + i),
    timelineStartUs: String(at * 1000),
    inPoint: String(from * 1000),
    outPoint: String((from + length) * 1000),
  }));
  if (!regions) return value;
  timeline.sources.push({ id: MUSIC, kind: "video", durationUs: "60000000" });
  timeline.tracks.push({
    id: BED,
    timelineId: timeline.id,
    kind: "audio",
    transitions: [],
    clips: [
      {
        ...model,
        id: uuid(900),
        trackId: BED,
        kind: "audio",
        sourceId: MUSIC,
        inPoint: "0",
        outPoint: String(end),
        timelineStartUs: "0",
      },
    ],
  });
  timeline.audioMixV1 = mix(regions);
  return value;
}
const db = (value: number) => 10 ** (value / 20);
const signal = new AbortController().signal;

test("a mix and a loudness target pass the job contract, and unknown fields do not", () => {
  const good = { ...input([[0, 0, 2000]], [[0, 1000000]]), loudness: TARGET };
  assert.deepEqual(parseRenderInput(good), good);
  assert.equal(renderEngine(good), "remotion");
  for (const loudness of [
    { ...TARGET, integratedLufs: 0 },
    { ...TARGET, filter: "volume=9" },
    { integratedLufs: -14 },
  ])
    assert.throws(() => parseRenderInput({ ...good, loudness }));
  const unsafe = structuredClone(good);
  unsafe.props.timeline.audioMixV1!.music!.ducking!.separationDb = 3;
  assert.throws(() => parseRenderInput(unsafe));
});

/** A mixed timeline that also draws a caption in a font of the project (US-407). */
function captioned(): TimelineInput {
  const value = input([[0, 0, 2000]], [[0, 1000000]]),
    { timeline } = value.props,
    track = uuid(810);
  timeline.tracks.push({
    id: track,
    timelineId: timeline.id,
    kind: "caption",
    transitions: [],
    clips: [
      {
        ...timeline.tracks[0]!.clips[0]!,
        id: uuid(811),
        trackId: track,
        kind: "caption",
        sourceId: null,
        text: "Hello مرحبا",
      },
    ],
  });
  timeline.fontRolesV1 = { captions: FONT };
  return { ...value, loudness: TARGET };
}

test("one render job takes font roles, an audio mix and a loudness target", () => {
  const good = captioned();
  assert.deepEqual(parseRenderInput(good), good);
  assert.equal(renderEngine(good), "remotion");
  assert.deepEqual(projectFontIds(good), [FONT]);
  // Neither part loses its own checks next to the other.
  const badMix = structuredClone(good),
    badFont = structuredClone(good);
  badMix.props.timeline.audioMixV1!.music!.ducking!.separationDb = 3;
  badFont.props.timeline.fontRolesV1 = { captions: "../a.ttf" };
  for (const bad of [badMix, badFont]) assert.throws(() => parseRenderInput(bad));
});

test("the staging limit counts music and fonts once each, and not the files of the mix", async () => {
  const work = await mkdtemp(path.join(tmpdir(), "render-fonts-mix-"));
  try {
    const value = captioned(),
      bundled = BUNDLED_FONTS.find((font) => font.id === "inter")!;
    const staged = async (
      sourceId: string,
      frequency: number,
    ): Promise<Omit<VerifiedAsset, "proxy">> => {
      const file = path.join(work, "source.wav");
      make("-f", "lavfi", "-i", `sine=f=${frequency}:r=48000:d=2`, "-ac", "2", file);
      const sha256 = await fileSha(file, signal),
        name = `${sha256}.wav`;
      await rename(file, path.join(work, name));
      return {
        sourceId,
        kind: "video",
        durationUs: "60000000",
        sha256,
        byteSize: (await stat(path.join(work, name))).size,
        name,
      };
    };
    const assets = [await staged(VOICE, 300), await staged(MUSIC, 500)];
    const font = {
      fontId: FONT,
      sha256: bundled.sha256,
      byteSize: bundled.byteSize,
      name: `${bundled.sha256}.ttf`,
    };
    await writeFile(path.join(work, font.name), await readBundledFont(bundled));
    const all = [...assets, font];
    // Exactly the files that staging wrote.
    const sizes = await Promise.all(
      (await readdir(work)).map(async (name) => (await stat(path.join(work, name))).size),
    );
    assert.equal(
      stagedBytes(all),
      sizes.reduce((sum, size) => sum + size, 0),
    );
    assert.deepEqual(await verifyStaged(value, assets, [font], work, signal), {
      assets,
      fonts: [font],
    });

    const installed = path.join(work, "installed.ttf");
    await writeFile(installed, await readBundledFont(bundled));
    const plan = mapTimeline(value),
      faces = await planTextFaces(value, plan, [font], work, installed),
      mixed = await renderAudioMix(plan, assets, new Set([VOICE, MUSIC]), work, signal, TARGET);
    const written = await readdir(work);
    assert.equal(faces.captions[0]!.name, font.name);
    assert.ok(mixed && written.includes(mixed));
    // The render child wrote more files, but what is staged is still the same.
    assert.ok(written.length > all.length);
    await verifyStaged(value, assets, [font], work, signal);

    // The coordinator applies the same sum before the first download.
    const resolved = (byteSize: number, asset: Omit<VerifiedAsset, "proxy">) => ({
        ...asset,
        byteSize,
        objectKey: "original",
        audioPresent: true,
      }),
      fonts: ResolvedFont[] = [{ ...font, objectKey: "font" }],
      music = resolved(1000, assets[1]!),
      room = MAX_STAGED_BYTES - music.byteSize - font.byteSize;
    const fitting = [resolved(room, assets[0]!), music];
    assert.deepEqual(fitWorkspace(fitting, fonts), fitting);
    assert.throws(
      () => fitWorkspace([resolved(room + 1, assets[0]!), music], fonts),
      /exceed the workspace limit/,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("gains reach the right tracks, and speech follows its clips through cuts", () => {
  // The source is cut from 2 s to 4 s; its second part comes one second later than it would.
  const plan = mapTimeline(
      input(
        [
          [0, 0, 2000],
          [3000, 4000, 2000],
        ],
        [
          [500000, 2500000],
          [3000000, 3500000],
          [3900000, 4500000],
          [5000000, 9000000],
        ],
      ),
    ),
    audio = timelineAudio(plan, new Set([VOICE, MUSIC]));
  assert.deepEqual(
    audio.parts.map((p) => [p.sourceId, p.music ?? false, p.gain.toFixed(4)]),
    [
      [VOICE, false, db(6).toFixed(4)],
      [VOICE, false, db(6).toFixed(4)],
      [MUSIC, true, db(-6).toFixed(4)],
    ],
  );
  assert.deepEqual(audio.music, {
    fadeInSamples: 24000,
    fadeOutSamples: 48000,
    ducking: {
      separationDb: 18,
      attackSamples: 4800,
      releaseSamples: 14400,
      speech: [
        { start: 24000, end: 96000 },
        { start: 144000, end: 168000 },
        { start: 192000, end: 240000 },
      ],
    },
  });
  // The voice level also stands by itself, for a loudness target that sets the level of the voice.
  assert.equal(audio.voiceGainDb, 6);
  assert.deepEqual(
    audio.parts.map((p) => p.ownGain),
    [1, 1, undefined],
  );
  // Without a sounding bed there is nothing to duck, and a plain timeline is untouched.
  assert.equal(timelineAudio(plan, new Set([VOICE])).music, undefined);
  assert.deepEqual(Object.keys(mapTimeline(input([[0, 0, 2000]], null))), ["clips", "timing"]);
});

test("speech that a cut puts side by side keeps two levels, unless one is only a rest", () => {
  const ranges = (second: readonly [number, number]) =>
    timelineAudio(
      mapTimeline(
        input(
          [
            [0, 0, 2000],
            [2000, 4000, 2000],
          ],
          [[500000, 2500000], second],
        ),
      ),
      new Set([VOICE, MUSIC]),
    ).music?.ducking?.speech;
  assert.deepEqual(ranges([3500000, 5000000]), [
    { start: 24000, end: 96000 },
    { start: 96000, end: 144000 },
  ]);
  assert.deepEqual(ranges([3500000, 4050000]), [{ start: 24000, end: 98400 }]);
});

/** Loudness from a separate FFmpeg run. */
const loudnessOf = (file: string) =>
  parseLoudnessSummary(
    spawnSync(
      "ffmpeg",
      ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"],
      { encoding: "utf8" },
    ).stderr,
  );
/** RMS level of one channel over [from, to) seconds, from astats. */
function channelLevel(file: string, channel: "FL" | "FR", from: number, to: number): number {
  const { stderr } = spawnSync(
    "ffmpeg",
    [
      ...["-hide_banner", "-nostats", "-i", file, "-af"],
      `pan=mono|c0=${channel},atrim=${from}:${to},astats=measure_perchannel=none`,
      ...["-f", "null", "-"],
    ],
    { encoding: "utf8" },
  );
  return Number(/RMS level dB: (-?[\d.]+)/.exec(stderr)![1]);
}
const make = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);

test(
  "real speech in both languages reaches the target after encoding (AC1)",
  { timeout: 120000 },
  async (t) => {
    const work = await mkdtemp(path.join(tmpdir(), "render-loudness-")),
      at = (name: string) => path.join(work, name);
    try {
      for (const name of ["en", "ar"]) {
        make(
          ...["-f", "lavfi", "-i", "testsrc2=s=128x72:r=30:d=8"],
          ...["-i", path.join(FIXTURES, `${name}.wav`), "-c:v", "libx264", "-preset", "ultrafast"],
          ...["-pix_fmt", "yuv420p", "-ar", "48000", "-c:a", "aac", at(`${name}.mp4`)],
        );
        const value: TimelineInput = {
          ...input([[0, 0, 8000]], null),
          profile: "final",
          loudness: TARGET,
        };
        value.props.timeline.sources[0]!.durationUs = "8000000";
        const asset: VerifiedAsset = {
          sourceId: VOICE,
          kind: "video",
          durationUs: "8000000",
          sha256: "a".repeat(64),
          byteSize: 1,
          name: `${name}.mp4`,
        };
        await renderFfmpegCut(value, [asset], work, signal, () => undefined);
        const { loudness } = await validateOutput(
          at("output.mp4"),
          value,
          signal,
          true,
          undefined,
          async () => true,
        );
        const before = loudnessOf(at(`${name}.mp4`)),
          after = loudnessOf(at("output.mp4"));
        t.diagnostic(
          `${name}: ${before.integratedLufs} -> ${after.integratedLufs} LUFS, ${after.truePeakDbtp} dBTP`,
        );
        assert.equal(loudness!.integratedLufs, after.integratedLufs);
        assert.ok(Math.abs(after.integratedLufs - TARGET.integratedLufs) <= 1);
        assert.ok(after.truePeakDbtp < TARGET.maxTruePeakDbtp);
        assert.ok(Math.abs(before.integratedLufs - TARGET.integratedLufs) > 1, "nothing to prove");
        await rm(at("output.mp4"));
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test(
  "music stays 12 dB below real speech after normalization and encoding (AC2)",
  { timeout: 120000 },
  async (t) => {
    const work = await mkdtemp(path.join(tmpdir(), "render-ducking-")),
      at = (name: string) => path.join(work, name);
    try {
      // Voice on the left and music on the right channel, so that both can be measured in the mix.
      make(
        ...["-i", path.join(FIXTURES, "en.wav"), "-af"],
        ...["aresample=48000,pan=stereo|c0=c0|c1=0*c0", "-c:a", "pcm_s16le", at("voice.wav")],
      );
      make(
        ...["-f", "lavfi", "-i"],
        "aevalsrc='0.25*(sin(2*PI*220*t)+sin(2*PI*554*t)+sin(2*PI*880*t))*(0.7+0.3*sin(2*PI*2*t))':s=48000:d=14",
        ...["-af", "pan=stereo|c0=0*c0|c1=c0", "-c:a", "pcm_s16le", at("music.wav")],
      );
      const value = input([[3000, 0, 8000]], [[0, 8000000]]);
      // The least separation leaves no room for loudnorm, which lifted the music by up to 8 dB here.
      value.props.timeline.audioMixV1!.music!.ducking!.separationDb = 12;
      const plan = mapTimeline(value);
      const assets = [
        { sourceId: VOICE, name: "voice.wav" },
        { sourceId: MUSIC, name: "music.wav" },
      ];
      const name = await renderAudioMix(
        plan,
        assets,
        new Set([VOICE, MUSIC]),
        work,
        signal,
        TARGET,
      );
      make("-i", at(name!), "-c:a", "aac", "-b:a", "192k", at("mix.m4a"));
      const speech = channelLevel(at("mix.m4a"), "FL", 3, 11),
        music = channelLevel(at("mix.m4a"), "FR", 3, 11),
        open = channelLevel(at("mix.m4a"), "FR", 1, 2.5),
        loudness = loudnessOf(at("mix.m4a"));
      t.diagnostic(
        `speech ${speech} dBFS, music ${music} under it and ${open} before it, ${loudness.integratedLufs} LUFS, ${loudness.truePeakDbtp} dBTP`,
      );
      assert.ok(speech - music >= 12, `only ${speech - music} dB`);
      assert.ok(open - music > 6, "the bed is audible between the speech");
      assertLoudnessTarget(
        {
          integratedLufs: loudness.integratedLufs,
          loudnessRangeLu: 0,
          truePeakDbtp: loudness.truePeakDbtp,
        },
        TARGET,
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test(
  "a voice gain that used to mute the voice keeps speech at the target and music below it",
  { timeout: 120000 },
  async (t) => {
    const work = await mkdtemp(path.join(tmpdir(), "render-voice-gain-")),
      at = (name: string) => path.join(work, name);
    try {
      make(
        ...["-i", path.join(FIXTURES, "en.wav"), "-af"],
        ...["aresample=48000,pan=stereo|c0=c0|c1=0*c0", "-c:a", "pcm_s16le", at("voice.wav")],
      );
      make(
        ...["-f", "lavfi", "-i", "aevalsrc='0|0.3*(sin(2*PI*220*t)+sin(2*PI*554*t))':s=48000:d=10"],
        ...["-c:a", "pcm_s16le", at("music.wav")],
      );
      const value = input([[1000, 0, 7000]], [[0, 7000000]]),
        mixV1 = value.props.timeline.audioMixV1!;
      mixV1.music!.ducking!.separationDb = 12;
      for (const voiceGainDb of [-60, -22, 12]) {
        value.props.timeline.audioMixV1 = { ...mixV1, voiceGainDb };
        const name = await renderAudioMix(
          mapTimeline(value),
          [
            { sourceId: VOICE, name: "voice.wav" },
            { sourceId: MUSIC, name: "music.wav" },
          ],
          new Set([VOICE, MUSIC]),
          work,
          signal,
          TARGET,
        );
        make("-i", at(name!), "-c:a", "aac", "-b:a", "192k", at("mix.m4a"));
        const speech = channelLevel(at("mix.m4a"), "FL", 1, 8),
          music = channelLevel(at("mix.m4a"), "FR", 1, 8),
          { integratedLufs } = loudnessOf(at("mix.m4a"));
        t.diagnostic(`${voiceGainDb} dB: speech ${speech}, music ${music}, ${integratedLufs} LUFS`);
        assert.ok(speech > -24, `speech at ${speech} dBFS`);
        assert.ok(speech - music >= 12, `only ${speech - music} dB`);
        assert.ok(Math.abs(integratedLufs - TARGET.integratedLufs) <= 1);
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test("music that stays too loud fails the job with its own code, and other errors pass", () => {
  const failure = musicDistanceFailure(new MusicDistanceError(3.2));
  assert.ok(failure instanceof RenderOutputError);
  assert.equal(failure.code, "render_output_music_level_invalid");
  const other = new Error("Missing verified source.");
  assert.equal(musicDistanceFailure(other), other);
});

test("an encoded file outside its loudness target is refused with the loudness code", () => {
  const check = (integratedLufs: number | null, truePeakDbtp: number) => () =>
    assertLoudnessTarget({ integratedLufs, truePeakDbtp, loudnessRangeLu: 0 }, TARGET);
  for (const [lufs, peak] of [
    [-13, -1],
    [-15, -1],
    // Nothing to normalize: too short to measure, or as good as silent.
    [null, -20],
    [-65, -40],
  ] as const)
    assert.doesNotThrow(check(lufs, peak));
  for (const [lufs, peak] of [
    [-12.9, -2],
    [-15.1, -2],
    [-14, -0.9],
    [null, -0.5],
  ] as const)
    assert.throws(
      check(lufs, peak),
      (e) => e instanceof RenderOutputError && e.code === "render_output_loudness_invalid",
    );
});
