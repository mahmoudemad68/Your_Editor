import { rm } from "node:fs/promises";
import {
  AUDIBLE_POWER,
  SEPARATION_MARGIN_DB,
  writeAudioMix,
  type AudioMixOptions,
  type AudioMixPart,
  type AudioMixRecipe,
  type DuckedLevels,
  type MusicBedRecipe,
} from "./audio-mix.js";
import { LEVEL_SAMPLES, type SampleRange } from "./mix-file.js";
import {
  levelProgramme,
  normalizeLoudness,
  programmeLoudness,
  QUIET_PROGRAMME_LUFS,
  SILENT_PROGRAMME_LUFS,
  type LoudnessGoal,
} from "./loudness-normalizer.js";

export interface SoundtrackRecipe extends Omit<AudioMixRecipe, "float"> {
  /** Without a goal the mix keeps the levels of its parts. */
  readonly loudness?: LoudnessGoal;
  /**
   * Voice level of the mix, already part of every `gain` that has an `ownGain`. Ducked music under
   * a loudness goal makes it the balance between the voice and the music. Default 0.
   */
  readonly voiceGainDb?: number;
}
/** The music is still too close to the speech in some range after all corrections. */
export class MusicDistanceError extends Error {
  constructor(
    /** Largest distance that is missing, in dB. */
    readonly missingDb: number,
  ) {
    super(`Music stays ${missingDb.toFixed(1)} dB too loud under speech.`);
    this.name = "MusicDistanceError";
  }
}
const MAX_ROUNDS = 4;
/** Encoding changes the distance by about this much. */
const ENCODING_DB = 0.3;
/** A correction aims this far above the required distance, because it also moves the last gain. */
const CORRECTION_DB = 0.5;
/** `writeAudioMix` accepts no larger distance. */
const MAX_SEPARATION_DB = 60;
/** 40 dB. Whoever turns a clip down this far does not want to hear it. */
const TURNED_DOWN = 0.01;
const total = (sums: Float64Array) => sums.reduce((sum, step) => sum + step, 0);
/** Level of the speech above the music in one range, in front of the last gain and limiter, in dB. */
const mixedSeparation = ({ speech, music }: DuckedLevels) =>
  10 * Math.log10(total(speech) / total(music));
const ownGain = (part: AudioMixPart) => part.ownGain ?? part.gain;
/** Level of the speech above the music in one range, behind the limiter, in dB. */
function separation(
  { start, end }: SampleRange,
  { speech, music }: DuckedLevels,
  gains: Float64Array,
): number {
  let spoken = 0,
    played = 0;
  const first = Math.floor(start / LEVEL_SAMPLES);
  for (let step = 0; step < speech.length; step++) {
    spoken += speech[step]! * gains[first + step]!;
    played += music[step]! * gains[first + step]!;
  }
  // A range without audible speech needs no ducking.
  return spoken / (end - start) >= AUDIBLE_POWER && played > 0
    ? 10 * Math.log10(spoken / played) - ENCODING_DB
    : Infinity;
}
/**
 * Mixes and, with a goal, normalizes a soundtrack into one 16-bit WAV.
 *
 * Ducked music needs the speech at its final level: loudnorm changes levels over time, so music
 * that was mixed in before would come closer to the speech. The other sound is therefore brought
 * to the goal first, the music is ducked against it, and the sum only gets one gain and a limiter.
 * The limiter lowers loud speech more than the music in its pauses, so the distance is measured
 * once more behind it, and the music ducked further in the ranges where it is not enough. A
 * `MusicDistanceError` says that this did not succeed.
 *
 * The goal decides the level of the voice, so `voiceGainDb` moves the music the other way instead.
 */
export async function writeSoundtrack(
  { loudness, voiceGainDb = 0, ...r }: SoundtrackRecipe,
  options: AudioMixOptions,
): Promise<void> {
  if (!loudness) return void (await writeAudioMix(r, options));
  const { samples, output } = r,
    raw = `${output}.raw.wav`,
    voice = `${output}.voice.wav`,
    other = r.parts.filter((p) => !p.music),
    bed = r.parts.filter((p) => p.music),
    normalize = async (
      parts: AudioMixRecipe["parts"],
      target: string,
      settings: { readonly corrected?: boolean; readonly quietLufs?: number } = {},
    ) => {
      await writeAudioMix(
        { samples, parts, output: raw, float: true, ...(r.music ? { music: r.music } : {}) },
        options,
      );
      const done = await normalizeLoudness(
        { input: raw, output: target, samples, ...settings, ...loudness },
        options,
      );
      await rm(raw);
      return done;
    };
  /** Gain of the bed that stands for `voiceGainDb`. */
  const balance = async (music: MusicBedRecipe): Promise<number> => {
    if (voiceGainDb >= 0) return 10 ** (-voiceGainDb / 20);
    // Music that gets louder than the voice would push it down in the levelled sum.
    await writeAudioMix(
      { samples, parts: bed, output: raw, float: true, music: { ...music, ducking: null } },
      options,
    );
    const room = loudness.integratedLufs - (await programmeLoudness(raw, options));
    await rm(raw);
    return 10 ** (Math.max(0, Math.min(-voiceGainDb, room)) / 20);
  };
  /**
   * Brings the voice to the goal, and returns the parts that make it in the mix, or null without
   * speech. A quiet recording is speech, but a clip that was turned down until nobody hears it is
   * not. When the whole voice is that quiet, only the other clips are raised, if they have sound:
   * loudnorm would bring the clips that were turned down up just as far.
   */
  const levelVoice = async (): Promise<readonly AudioMixPart[] | null> => {
    const own = other.map((p) => ({ ...p, gain: ownGain(p) })),
      heard = own.filter((p) => p.gain > TURNED_DOWN),
      down = own.filter((p) => p.gain <= TURNED_DOWN),
      level = (parts: readonly AudioMixPart[], quietLufs: number) =>
        normalize(parts, voice, { corrected: false, quietLufs });
    const levelled: AudioMixPart = {
      path: voice,
      ...{ sourceStart: 0, outputStart: 0, samples, gain: 1, rampIn: false, rampOut: false },
    };
    if (down.length && (await level(own, QUIET_PROGRAMME_LUFS))) return [levelled];
    if (heard.length && (await level(heard, SILENT_PROGRAMME_LUFS))) return [levelled, ...down];
    return null;
  };
  try {
    const { music } = r,
      ducking = music?.ducking;
    if (!ducking?.speech.length || !other.length || !bed.length)
      return void (await normalize(r.parts, output));
    // Without speech to bring to the goal, the music alone makes the programme.
    const spoken = await levelVoice();
    if (!spoken) return void (await normalize(r.parts, output));
    const parts = [...spoken, ...bed],
      gain = await balance(music!);
    let speech = ducking.speech;
    for (let round = 1; ; round++) {
      const levels = await writeAudioMix(
          {
            ...{ samples, parts, output: raw, float: true },
            music: { ...music!, gain, ducking: { ...ducking, speech } },
          },
          options,
        ),
        gains = await levelProgramme({ input: raw, output, samples, ...loudness }, options);
      await rm(raw);
      const missing = ducking.speech.map(
        (range, i) =>
          (range.separationDb ?? ducking.separationDb) - separation(range, levels![i]!, gains),
      );
      const most = Math.max(...missing);
      if (most <= 0) return;
      if (round === MAX_ROUNDS) {
        // The allowance for the encoder is no reason to refuse a mix that has the distance.
        if (most <= ENCODING_DB) return;
        throw new MusicDistanceError(most - ENCODING_DB);
      }
      speech = speech.map((range, i) => {
        if (missing[i]! <= 0) return range;
        // Not from the requested distance: music can be further below the speech already, or, under
        // speech that only the last gain made audible, not ducked at all.
        const separationDb =
          mixedSeparation(levels![i]!) + missing[i]! + CORRECTION_DB - SEPARATION_MARGIN_DB;
        return { ...range, separationDb: Math.max(0, Math.min(MAX_SEPARATION_DB, separationDb)) };
      });
    }
  } finally {
    for (const file of [raw, voice]) await rm(file, { force: true });
  }
}
