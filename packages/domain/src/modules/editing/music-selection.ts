/** Music of the asset registry for a whole video (US-414): which track, how it repeats and how it
 * fades. The tempo of a track gives the places where a repetition and a fade do not break the beat.
 * All of it follows from the arguments, so the same request on the same registry has one answer. */
import { MUSIC_LOOP_LIMITS } from "../../kernel/music-loop.js";
import { frameTime, type FrameRate } from "../../kernel/time.js";
import { AUDIO_MIX_LIMITS, type MusicClip } from "./audio-mix.js";

/** The moods a caller can ask for. A pack can name others, but no request finds a track by them. */
export const MUSIC_MOODS = Object.freeze([
  "calm",
  "confident",
  "corporate",
  "curious",
  "dark",
  "dreamy",
  "driving",
  "energetic",
  "epic",
  "focused",
  "friendly",
  "gentle",
  "happy",
  "hopeful",
  "peaceful",
  "relaxed",
  "serious",
  "tense",
  "uplifting",
  "warm",
] as const);
export type MusicMood = (typeof MUSIC_MOODS)[number];

export interface MusicTrack {
  readonly assetId: string;
  readonly durationUs: bigint;
  readonly bpm: number;
  readonly moods: readonly string[];
  /** The checked loop of the registry. Without it the track never repeats. */
  readonly loop?: { readonly startUs: bigint; readonly endUs: bigint };
}
export interface MusicRequest {
  /** A track has at least one of them. */
  readonly moods: readonly MusicMood[];
  readonly minBpm: number;
  readonly maxBpm: number;
}
export interface MusicTarget {
  /** Length of the video. The bed starts at 0. */
  readonly durationUs: bigint;
  readonly frameRate: FrameRate;
  /** Stable UUIDv7 of the numbered clip. */
  readonly identify: (index: number) => string;
}
export interface MusicChoice {
  readonly track: MusicTrack;
  readonly clips: MusicClip[];
  readonly fadeInUs: bigint;
  readonly fadeOutUs: bigint;
}

const MINUTE_US = 60_000_000n;
/** The registry has no time signature, so four beats are assumed. */
const BEATS_PER_BAR = 4n;
/** From the start of the music, never added up, so rounding does not grow. */
const beatTime = (beats: bigint, bpm: number) => (beats * MINUTE_US) / BigInt(bpm);

/** First frame that starts at `time` or later. */
function frameFrom(time: bigint, rate: FrameRate): bigint {
  const scale = 1_000_000n * rate.denominator,
    frame = (time * rate.numerator + scale - 1n) / scale;
  // The frame clock rounds, so this frame can start a microsecond early.
  return frameTime(frame, rate) < time ? frame + 1n : frame;
}
/**
 * The track from its start until the end of the video. Only a track with a loop repeats: it plays to
 * the end of the loop and goes on at its start, again and again. Clips start on frames and a loop
 * seldom ends on one, so a repetition starts on the next frame and skips the part of a frame that it
 * comes late: the beat goes on exactly. The import has measured the sound around every cut up to
 * `lateUs` behind the loop, so none is made later. Null if the track cannot fill the video.
 */
function placeMusic(track: MusicTrack, target: MusicTarget): MusicClip[] | null {
  const { durationUs: end, frameRate: rate, identify } = target,
    { loop } = track,
    clip = (index: number, start: bigint, inPoint: bigint, length: bigint): MusicClip => ({
      clipId: identify(index),
      inPoint: String(inPoint),
      outPoint: String(inPoint + length),
      timelineStartUs: String(start),
    });
  if (track.durationUs >= end) return [clip(0, 0n, 0n, end)];
  const { minUs, tailUs, lateUs } = MUSIC_LOOP_LIMITS;
  // The registry has no other loops, and the clips below depend on it.
  if (!loop || loop.endUs - loop.startUs < minUs || loop.endUs + tailUs > track.durationUs)
    return null;
  const clips: MusicClip[] = [],
    // From the start of the music, never added up, so rounding does not grow.
    turn = (n: bigint) => loop.endUs + (n - 1n) * (loop.endUs - loop.startUs);
  let start = 0n;
  for (let n = 0; start < end; n++) {
    if (n === AUDIO_MIX_LIMITS.maxMusicClips) return null;
    const turned = turn(BigInt(n + 1)),
      frame = frameTime(frameFrom(turned, rate), rate),
      next = frame < end ? frame : end;
    // The track plays until `next`, and the next repetition starts as far behind the loop start.
    if (next - turned > lateUs) return null;
    clips.push(clip(n, start, n === 0 ? 0n : loop.startUs + start - turn(BigInt(n)), next - start));
    start = next;
  }
  return clips;
}
/** Up to two beats in and two bars out. The fade out starts on a beat. Both are shorter in a short
 * video, where together they take less than half of it. */
function musicFades(bpm: number, end: bigint): { fadeInUs: bigint; fadeOutUs: bigint } {
  const least = (a: bigint, b: bigint) => (a < b ? a : b);
  let beats = 2n * BEATS_PER_BAR;
  while (beats > 1n && beatTime(beats, bpm) * 4n > end) beats /= 2n;
  const wanted = least(beatTime(beats, bpm), end / 4n),
    onBeat = end - beatTime(((end - wanted) * BigInt(bpm)) / MINUTE_US, bpm);
  return {
    fadeInUs: least(beatTime(beats > 4n ? 2n : 1n, bpm), end / 8n),
    fadeOutUs: onBeat * 3n <= end ? onBeat : wanted,
  };
}
/**
 * The track with most of the moods, then the one that repeats least, then the lowest ID. Null if no
 * track fits the request and fills the video.
 */
export function chooseMusic(
  tracks: readonly MusicTrack[],
  request: MusicRequest,
  target: MusicTarget,
): MusicChoice | null {
  let best: { track: MusicTrack; clips: MusicClip[]; moods: number } | null = null;
  if (target.durationUs <= 0n) return null;
  for (const track of tracks) {
    const moods = request.moods.filter((mood) => track.moods.includes(mood)).length;
    if (moods === 0 || track.bpm < request.minBpm || track.bpm > request.maxBpm) continue;
    const clips = placeMusic(track, target);
    if (!clips) continue;
    const order = best
      ? best.moods - moods ||
        clips.length - best.clips.length ||
        (track.assetId < best.track.assetId ? -1 : 1)
      : -1;
    if (order < 0) best = { track, clips, moods };
  }
  return best && { ...best, ...musicFades(best.track.bpm, target.durationUs) };
}
