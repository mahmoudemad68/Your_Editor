import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "vitest";
import { createUuidV7 } from "../../kernel/id.js";
import { MUSIC_LOOP_LIMITS } from "../../kernel/music-loop.js";
import { frameRate, frameTime } from "../../kernel/time.js";
import { AUDIO_MIX_LIMITS } from "./audio-mix.js";
import {
  MUSIC_MOODS,
  chooseMusic,
  type MusicRequest,
  type MusicTarget,
  type MusicTrack,
} from "./music-selection.js";

const id = (n: number) => createUuidV7(1700000000000 + n, new Uint8Array(10).fill(n % 256));
const SECOND = 1_000_000n;
const track = (n: number, change: Partial<MusicTrack> = {}): MusicTrack => ({
  assetId: id(n),
  durationUs: 24n * SECOND,
  bpm: 120,
  moods: ["calm"],
  loop: { startUs: 0n, endUs: ((change.durationUs ?? 24n * SECOND) * 2n) / 3n },
  ...change,
});
const request = (change: Partial<MusicRequest> = {}): MusicRequest => ({
  moods: ["calm", "warm"],
  minBpm: 60,
  maxBpm: 140,
  ...change,
});
const target = (seconds: number, change: Partial<MusicTarget> = {}): MusicTarget => ({
  durationUs: BigInt(Math.round(seconds * 1e6)),
  frameRate: frameRate(30n, 1n),
  identify: id,
  ...change,
});
const chosen = (tracks: MusicTrack[], seconds = 20, change: Partial<MusicRequest> = {}) =>
  chooseMusic(tracks, request(change), target(seconds))?.track.assetId ?? null;

test("the moods decide first, then the repetitions, then the ID", () => {
  const both = track(1, { moods: ["warm", "epic", "calm"], durationUs: 9n * SECOND }),
    long = track(2, { durationUs: 60n * SECOND }),
    short = track(3, { durationUs: 9n * SECOND }),
    twin = track(4, { durationUs: 90n * SECOND });
  assert.equal(chosen([twin, short, long, both]), id(1));
  assert.equal(chosen([twin, short, long]), id(2));
  assert.equal(chosen([long, short, twin]), id(2));
  assert.equal(chosen([short]), id(3));
});

test("a track outside the request is never a substitute", () => {
  assert.equal(chosen([track(1, { moods: ["tense"] })]), null);
  assert.equal(chosen([track(1)], 20, { minBpm: 121 }), null);
  assert.equal(chosen([track(1)], 20, { maxBpm: 119 }), null);
  assert.equal(chosen([track(1)], 20, { minBpm: 120, maxBpm: 120 }), id(1));
  assert.equal(chosen([]), null);
  assert.equal(chosen([track(1)], 0), null);
});

test("a track that cannot fill the video is left out", () => {
  // It ends with its loop, or a microsecond before the part behind it that the import measures.
  const loop = { startUs: 0n, endUs: 2n * SECOND };
  assert.equal(chosen([track(1, { durationUs: 2n * SECOND, loop })]), null);
  assert.equal(chosen([track(1, { durationUs: 2n * SECOND + 249_999n, loop })]), null);
  assert.equal(chosen([track(1, { durationUs: 2n * SECOND + 250_000n, loop })]), id(1));
  assert.equal(chosen([track(1, { durationUs: 1n })]), null);
  // Two seconds repeat at most 128 times.
  const bar = track(1, { durationUs: 3n * SECOND, loop });
  assert.equal(chosen([bar], 256), id(1));
  assert.equal(chosen([bar], 256.1), null);
  assert.equal(chosen([bar, track(2)], 256.1), id(2));
});

test("a track without a checked loop plays once or not at all", () => {
  const once = ({ loop: _, ...rest }: MusicTrack): MusicTrack => rest;
  assert.equal(chosen([once(track(1))], 24), id(1));
  assert.equal(chosen([once(track(1))], 24.000001), null);
  assert.equal(chosen([once(track(1)), track(2)], 48), id(2));
  // More moods do not make up for it.
  assert.equal(chosen([once(track(1, { moods: ["calm", "warm"] })), track(2)], 48), id(2));
});

const RATES = [frameRate(25n, 1n), frameRate(30000n, 1001n)];
test("QA-414R1-1: every cut leaves and enters the loop at the same place, less than a frame late", () => {
  const video = 1500n * SECOND;
  for (const rate of RATES) {
    const frame = frameTime(1n, rate),
      on = frameTime(500n, rate);
    for (const [name, endUs, first] of [
      ["on a frame", on, 0n],
      ["just before a frame", on - 1n, 1n],
      ["just behind a frame", on + 1n, frameTime(501n, rate) - on - 1n],
    ] as const) {
      const loop = { startUs: 3n * SECOND, endUs },
        length = endUs - loop.startUs,
        { clips } = chooseMusic(
          [track(1, { loop })],
          request(),
          target(0, { durationUs: video, frameRate: rate }),
        )!;
      assert.ok(clips.length > 80, name);
      assert.deepEqual([clips[0]!.timelineStartUs, clips[0]!.inPoint], ["0", "0"]);
      for (const [n, clip] of clips.entries()) {
        const cut = BigInt(clip.timelineStartUs) + BigInt(clip.outPoint) - BigInt(clip.inPoint),
          next = clips[n + 1];
        if (!next) {
          assert.equal(cut, video, "the last repetition is trimmed");
          break;
        }
        assert.equal(next.timelineStartUs, String(cut), "no gap and no overlap");
        // From the start of the music, so an error of one turn would stay in all later ones.
        const late = cut - (endUs + BigInt(n) * length);
        assert.ok(late >= 0n && late <= frame, `${name}, cut ${n}: ${late}`);
        if (n === 0) assert.equal(late, first, name);
        assert.equal(BigInt(clip.outPoint), endUs + late);
        assert.equal(BigInt(next.inPoint), loop.startUs + late);
      }
    }
  }
});

test("QA-414R1-1: no cut lies behind the sound that the import measured", () => {
  const act = (endUs: bigint, fps: bigint, seconds = 40, durationUs = 24n * SECOND) =>
    chooseMusic(
      [track(1, { durationUs, loop: { startUs: 0n, endUs } })],
      request(),
      target(seconds, { frameRate: frameRate(fps, 1n) }),
    )?.clips.map((c) => c.inPoint) ?? null;
  // 16.000001 s is a microsecond behind a frame, so the next one comes almost a frame later.
  assert.deepEqual(act(16_000_001n, 5n), ["0", "199999", "199998"]);
  assert.equal(act(16_000_001n, 4n), null);
  // The place of the cut counts and not the rate.
  assert.deepEqual(act(16_000_000n, 4n), ["0", "0", "0"]);
  // The video ends before the next frame, but 290 ms behind the loop.
  assert.equal(act(20_010_000n, 1n, 20.3, 20_260_000n), null);
  assert.deepEqual(act(20_010_000n, 1n, 20.2, 20_260_000n), ["0"]);
  // The track covers the video, so nothing repeats.
  assert.deepEqual(act(16_000_001n, 4n, 24), ["0"]);
});

test("a longer track is trimmed, and a shorter one repeats its loop", () => {
  const trimmed = chooseMusic([track(1, { durationUs: 60n * SECOND })], request(), target(20.5))!;
  assert.deepEqual(trimmed.clips, [
    { clipId: id(0), inPoint: "0", outPoint: "20500000", timelineStartUs: "0" },
  ]);
  const looped = chooseMusic([track(1)], request(), target(40))!;
  assert.deepEqual(
    looped.clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    [
      ["0", "0", "16000000"],
      ["16000000", "0", "16000000"],
      ["32000000", "0", "8000000"],
    ],
  );
  // The intro is heard once. No loop ends on a frame of 30000/1001, so a repetition starts late, by
  // less than one, and as far into the loop.
  const intro = chooseMusic(
    [track(1, { loop: { startUs: 4n * SECOND, endUs: 20n * SECOND } })],
    request(),
    target(40, { frameRate: frameRate(30000n, 1001n) }),
  )!;
  assert.deepEqual(
    intro.clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    [
      ["0", "0", "20020000"],
      ["20020000", "4020000", "20002633"],
      ["36002633", "4002633", "8000000"],
    ],
  );
});

test("fades last whole beats, end with the video and fit a short one", () => {
  const fades = (seconds: number, bpm = 120) => {
    const { fadeInUs, fadeOutUs } = chooseMusic(
      [track(1, { bpm, durationUs: 1800n * SECOND })],
      request({ minBpm: 20, maxBpm: 300 }),
      target(seconds),
    )!;
    return [Number(fadeInUs), Number(fadeOutUs)];
  };
  assert.deepEqual(fades(60), [1000000, 4000000]);
  // The fade out starts on the beat at 56 s.
  assert.deepEqual(fades(60.3), [1000000, 4300000]);
  assert.deepEqual(fades(8), [500000, 2000000]);
  assert.deepEqual(fades(1), [125000, 250000]);
  assert.deepEqual(fades(120, 20), [6000000, 24000000]);
});

test("every bed covers the whole video, stays inside its track and repeats exactly", () => {
  fc.assert(
    fc.property(
      fc.record({
        bpm: fc.integer({ min: 20, max: 300 }),
        durationUs: fc.bigInt({ min: 1n, max: 200n * SECOND }),
        loop: fc.record({
          startUs: fc.bigInt({ min: 0n, max: 100n * SECOND }),
          endUs: fc.bigInt({ min: 0n, max: 200n * SECOND }),
        }),
        end: fc.bigInt({ min: 1n, max: 1800n * SECOND }),
        rate: fc.constantFrom(
          frameRate(24n, 1n),
          frameRate(25n, 1n),
          frameRate(30000n, 1001n),
          frameRate(60n, 1n),
          frameRate(3n, 1n),
        ),
      }),
      ({ bpm, durationUs, loop, end, rate }) => {
        const choice = chooseMusic(
          [track(1, { bpm, durationUs, loop })],
          request({ minBpm: 20, maxBpm: 300 }),
          target(0, { durationUs: end, frameRate: rate }),
        );
        if (!choice) return;
        const { clips, fadeInUs, fadeOutUs } = choice;
        let at = 0n;
        for (const [n, clip] of clips.entries()) {
          const start = BigInt(clip.timelineStartUs),
            from = BigInt(clip.inPoint),
            to = BigInt(clip.outPoint);
          assert.equal(start, at, "no gap and no overlap");
          assert.ok(from >= 0n && from < to && to <= durationUs);
          // On a frame, and less than one frame late.
          const frame = (start * rate.numerator + 500000n) / (1000000n * rate.denominator);
          assert.ok([frame, frame + 1n].some((f) => frameTime(f, rate) === start));
          assert.ok(from - (n ? loop.startUs : 0n) <= frameTime(1n, rate) + 2n);
          // The music is whole loops back, to the microsecond.
          assert.equal(start - from, BigInt(n) * (loop.endUs - loop.startUs));
          if (clips.length > 1) assert.ok(to <= loop.endUs + MUSIC_LOOP_LIMITS.lateUs);
          at += to - from;
        }
        assert.equal(at, end);
        assert.ok(clips.length <= AUDIO_MIX_LIMITS.maxMusicClips);
        assert.ok(fadeInUs >= 0n && fadeOutUs >= 0n && (fadeInUs + fadeOutUs) * 2n <= end);
        assert.ok(fadeOutUs <= AUDIO_MIX_LIMITS.maxFadeUs);
      },
    ),
    { numRuns: 500 },
  );
});

test("the moods that a caller can ask for have the form of the registry", () => {
  assert.equal(new Set(MUSIC_MOODS).size, MUSIC_MOODS.length);
  for (const mood of MUSIC_MOODS) assert.match(mood, /^[a-z]{1,12}$/);
});
