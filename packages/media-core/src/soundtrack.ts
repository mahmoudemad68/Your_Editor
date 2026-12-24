import { rm } from "node:fs/promises";
import {
  AUDIBLE_POWER,
  writeAudioMix,
  type AudioMixOptions,
  type AudioMixRecipe,
  type DuckedLevels,
} from "./audio-mix.js";
import { LEVEL_SAMPLES, type SampleRange } from "./mix-file.js";
import { levelProgramme, normalizeLoudness, type LoudnessGoal } from "./loudness-normalizer.js";

export interface SoundtrackRecipe extends Omit<AudioMixRecipe, "float"> {
  /** Without a goal the mix keeps the levels of its parts. */
  readonly loudness?: LoudnessGoal;
}
const MAX_ROUNDS = 4;
/** Encoding changes the distance by about this much. */
const ENCODING_DB = 0.3;
/** Least level of the speech above the music in any range, behind the limiter, in dB. */
function leastSeparation(
  ranges: readonly SampleRange[],
  { speech, music }: DuckedLevels,
  gains: Float64Array,
): number {
  let least = Infinity;
  for (const { start, end } of ranges) {
    let spoken = 0,
      played = 0;
    const last = Math.ceil(end / LEVEL_SAMPLES);
    for (let step = Math.floor(start / LEVEL_SAMPLES); step < last; step++) {
      spoken += speech[step]! * gains[step]!;
      played += music[step]! * gains[step]!;
    }
    // A range without audible speech was not ducked either.
    if (spoken / (end - start) >= AUDIBLE_POWER && played > 0)
      least = Math.min(least, 10 * Math.log10(spoken / played) - ENCODING_DB);
  }
  return least;
}
/**
 * Mixes and, with a goal, normalizes a soundtrack into one 16-bit WAV.
 *
 * Ducked music needs the speech at its final level: loudnorm changes levels over time, so music
 * that was mixed in before would come closer to the speech. The other sound is therefore brought
 * to the goal first, the music is ducked against it, and the sum only gets one gain and a limiter.
 * The limiter lowers loud speech more than the music in its pauses, so the distance is measured
 * once more behind it, and the music ducked further where it is not enough.
 */
export async function writeSoundtrack(
  { loudness, ...r }: SoundtrackRecipe,
  options: AudioMixOptions,
): Promise<void> {
  if (!loudness) return void (await writeAudioMix(r, options));
  const { samples, output } = r,
    raw = `${output}.raw.wav`,
    voice = `${output}.voice.wav`,
    other = r.parts.filter((p) => !p.music),
    normalize = async (parts: AudioMixRecipe["parts"], target: string, corrected = true) => {
      await writeAudioMix(
        { samples, parts, output: raw, float: true, ...(r.music ? { music: r.music } : {}) },
        options,
      );
      const done = await normalizeLoudness(
        { input: raw, output: target, samples, corrected, ...loudness },
        options,
      );
      await rm(raw);
      return done;
    };
  try {
    const ducking = r.music?.ducking;
    if (!ducking?.speech.length || !other.length || other.length === r.parts.length)
      return void (await normalize(r.parts, output));
    // Without speech to bring to the goal, the music alone makes the programme.
    if (!(await normalize(other, voice, false))) return void (await normalize(r.parts, output));
    const spoken = {
        path: voice,
        ...{ sourceStart: 0, outputStart: 0, samples, gain: 1, rampIn: false, rampOut: false },
      },
      parts = [spoken, ...r.parts.filter((p) => p.music)];
    let separationDb = ducking.separationDb;
    for (let round = 1; ; round++) {
      const music = { ...r.music!, ducking: { ...ducking, separationDb } },
        levels = await writeAudioMix({ samples, parts, output: raw, float: true, music }, options),
        gains = await levelProgramme({ input: raw, output, samples, ...loudness }, options);
      await rm(raw);
      const missing = ducking.separationDb - leastSeparation(ducking.speech, levels!, gains);
      if (missing <= 0 || round === MAX_ROUNDS) return;
      separationDb = Math.min(60, separationDb + missing + 0.5);
    }
  } finally {
    for (const file of [raw, voice]) await rm(file, { force: true });
  }
}
