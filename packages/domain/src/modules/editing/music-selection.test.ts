import assert from "node:assert/strict";
import fc from "fast-check";
import { test } from "vitest";
import { createUuidV7 } from "../../kernel/id.js";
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
  // Less than one bar, and nothing at all.
  assert.equal(chosen([track(1, { durationUs: 2n * SECOND })]), null);
  assert.equal(chosen([track(1, { durationUs: 1n })]), null);
  // One bar of two seconds repeats at most 128 times.
  const bar = track(1, { durationUs: 3n * SECOND });
  assert.equal(chosen([bar], 256), id(1));
  assert.equal(chosen([bar], 256.1), null);
  assert.equal(chosen([bar, track(2)], 256.1), id(2));
});

test("a longer track is trimmed, and a shorter one repeats whole phrases", () => {
  const trimmed = chooseMusic([track(1, { durationUs: 60n * SECOND })], request(), target(20.5))!;
  assert.deepEqual(trimmed.clips, [
    { clipId: id(0), inPoint: "0", outPoint: "20500000", timelineStartUs: "0" },
  ]);
  // 24 s at 120 BPM are three phrases of 8 s. The third is what the last repetition runs into.
  const looped = chooseMusic([track(1)], request(), target(40))!;
  assert.deepEqual(
    looped.clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    [
      ["0", "0", "16000000"],
      ["16000000", "0", "16000000"],
      ["32000000", "0", "8000000"],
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

test("every bed covers the whole video, stays inside its track and keeps the beat", () => {
  fc.assert(
    fc.property(
      fc.record({
        bpm: fc.integer({ min: 20, max: 300 }),
        durationUs: fc.bigInt({ min: 1n, max: 200n * SECOND }),
        end: fc.bigInt({ min: 1n, max: 1800n * SECOND }),
        rate: fc.constantFrom(
          frameRate(24n, 1n),
          frameRate(25n, 1n),
          frameRate(30000n, 1001n),
          frameRate(60n, 1n),
        ),
      }),
      ({ bpm, durationUs, end, rate }) => {
        const choice = chooseMusic(
          [track(1, { bpm, durationUs })],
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
          assert.ok(from <= frameTime(1n, rate) + 2n);
          // The music is a whole number of bars back, to the microsecond.
          const beats = Number(start - from) / (60e6 / bpm);
          assert.ok(Math.abs(beats - 4 * Math.round(beats / 4)) * (60e6 / bpm) < 1.01, `${n}`);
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
