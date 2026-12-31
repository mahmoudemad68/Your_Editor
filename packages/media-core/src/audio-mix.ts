import { boundedNumber, buildFfmpegArgs, localMediaPath } from "./ffmpeg-builder.js";
import { FfmpegExecutor, type FfmpegProcessGroup } from "./ffmpeg-executor.js";
import { LEVEL_SAMPLES, MIX_SAMPLE_RATE, MixFile, type SampleRange } from "./mix-file.js";

export { MIX_SAMPLE_RATE, type SampleRange } from "./mix-file.js";
/** 5 ms, the same ramp the cut recipe uses. */
export const JOIN_RAMP_SAMPLES = 240;
const MAX_SAMPLES = 1800 * MIX_SAMPLE_RATE;
/** 60 dB, for a very quiet bed. */
const MAX_BED_GAIN = 1000;

/** One clip's sound. All positions count samples per channel at MIX_SAMPLE_RATE. */
export interface AudioMixPart {
  readonly path: string;
  readonly sourceStart: number;
  readonly outputStart: number;
  readonly samples: number;
  readonly gain: number;
  /** Ramp from or to silence where the sound does not continue on the other side of the edge. */
  readonly rampIn: boolean;
  readonly rampOut: boolean;
  /**
   * Longer linear fades of a transition, by positions in the mix. They replace the ramp of their
   * edge. Two parts that fade over one range always add up to the level of one. A range can reach
   * past its edge, up to the length of the part: the sound then runs backwards from there, so
   * nothing outside the part is heard.
   */
  readonly fadeIn?: SampleRange;
  readonly fadeOut?: SampleRange;
  /** Part of the music bed: `AudioMixRecipe.music` applies to it. */
  readonly music?: boolean;
  /** `gain` without the voice level of the mix, if that is part of it. See `writeSoundtrack`. */
  readonly ownGain?: number;
}
export interface MusicBedRecipe {
  /** Gain of the whole bed on top of those of its parts. Default 1. */
  readonly gain?: number;
  /** Fades at the start and the end of the whole bed. */
  readonly fadeInSamples: number;
  readonly fadeOutSamples: number;
  readonly ducking: {
    /** Required level of the music below the other sound in every speech range. */
    readonly separationDb: number;
    readonly attackSamples: number;
    readonly releaseSamples: number;
    /**
     * Ascending and disjoint. A range can need a larger distance than the others. One with its own
     * distance ducks the music even if its speech is below `AUDIBLE_POWER`.
     */
    readonly speech: readonly (SampleRange & { readonly separationDb?: number })[];
  } | null;
}
export interface AudioMixRecipe {
  readonly parts: readonly AudioMixPart[];
  readonly samples: number;
  /** A new stereo WAV file. */
  readonly output: string;
  readonly music?: MusicBedRecipe;
  /** 32-bit float samples, which cannot clip, for a mix that is normalized next. Default 16-bit. */
  readonly float?: boolean;
}
export interface AudioMixOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly processGroup?: FfmpegProcessGroup;
}
/** The part of one decoded block, whose first sample is `position` in its source, that is used. */
interface UsedBlock {
  /** Position in the mix, and length. */
  readonly at: number;
  readonly count: number;
  /** Sample with the part's own gain and join ramps. */
  value(index: number, channel: number): number;
}
function usedBlocks(part: AudioMixPart, block: Buffer, position: number): UsedBlock[] {
  const end = part.outputStart + part.samples,
    shift = part.sourceStart - part.outputStart,
    blockEnd = position + block.length / 8;
  // At least one sample, so that even a one-sample part starts in silence.
  const ramp = Math.min(JOIN_RAMP_SAMPLES, Math.max(1, Math.floor(part.samples / 2)));
  const { fadeIn, fadeOut } = part;
  const gainAt = (at: number) => {
    const n = at - part.outputStart;
    let gain = part.gain;
    if (part.rampIn && n < ramp) gain *= n / ramp;
    if (part.rampOut && part.samples - 1 - n < ramp) gain *= (part.samples - 1 - n) / ramp;
    if (fadeIn && at < fadeIn.end) gain *= (at - fadeIn.start) / (fadeIn.end - fadeIn.start);
    if (fadeOut && at >= fadeOut.start)
      gain *= 1 - (at - fadeOut.start) / (fadeOut.end - fadeOut.start);
    return gain;
  };
  /** The positions from..until of the mix, each with the source sample `mirror - at`, or with its
   * own one without a mirror, as far as this block has them. */
  const used = (from: number, until: number, mirror?: number): UsedBlock[] => {
    const at = Math.max(from, mirror === undefined ? position - shift : mirror - blockEnd + 1),
      last = Math.min(until, mirror === undefined ? blockEnd - shift : mirror - position + 1);
    if (at >= last) return [];
    return [
      {
        at,
        count: last - at,
        value(index, channel) {
          const source = mirror === undefined ? at + index + shift : mirror - at - index;
          return block.readFloatLE((source - position) * 8 + channel * 4) * gainAt(at + index);
        },
      },
    ];
  };
  return [
    ...used(part.outputStart, end),
    // The sample at each edge comes twice, once for each direction.
    ...(fadeIn ? used(fadeIn.start, part.outputStart, 2 * part.outputStart - 1 + shift) : []),
    ...(fadeOut ? used(end, fadeOut.end, 2 * end - 1 + shift) : []),
  ];
}
/** Every sample that a fade needs is one of the part, and its edge has no second ramp. */
function checkFades(part: AudioMixPart, samples: number): void {
  const end = part.outputStart + part.samples;
  if ((part.fadeIn && part.rampIn) || (part.fadeOut && part.rampOut))
    throw new Error("An edge has a ramp or a fade.");
  if (part.fadeIn) {
    boundedNumber(part.fadeIn.start, Math.max(0, part.outputStart - part.samples), end, true);
    boundedNumber(part.fadeIn.end, Math.max(part.fadeIn.start + 1, part.outputStart), end, true);
  }
  if (part.fadeOut) {
    boundedNumber(part.fadeOut.end, end, Math.min(samples, end + part.samples), true);
    boundedNumber(part.fadeOut.start, part.outputStart, end - 1, true);
  }
}

/** Control points of the ducking curve, 1 ms apart, with straight lines between them. */
const STEP = 48;
/** Speech below this power is not audible, for example from a muted clip, and ducks nothing. */
export const AUDIBLE_POWER = 1e-6;
/** The encoder and the 16-bit file move levels a little; the required separation has to survive. */
export const SEPARATION_MARGIN_DB = 1;
/**
 * Gain that keeps the music at the required distance in each speech range. It falls before the
 * range and is fully down at its first sample, then holds until its end. Between ranges that are
 * too close for a release and an attack, it moves straight from one level to the next.
 */
function duckingCurve(
  samples: number,
  ducking: NonNullable<MusicBedRecipe["ducking"]>,
  levels: readonly { readonly speech: number; readonly music: number }[],
): (at: number) => number {
  const points = new Float32Array(Math.ceil(samples / STEP) + 2).fill(1);
  const lower = (point: number, db: number) => {
    if (point >= 0 && point < points.length)
      points[point] = Math.min(points[point]!, 10 ** (db / 20));
  };
  const attack = Math.ceil(ducking.attackSamples / STEP),
    release = Math.ceil(ducking.releaseSamples / STEP);
  let previous: { last: number; db: number } | undefined;
  ducking.speech.forEach(({ start, end, separationDb }, i) => {
    const { speech, music } = levels[i]!,
      audible = separationDb === undefined ? AUDIBLE_POWER : Number.MIN_VALUE;
    if (speech < audible || music === 0) return;
    const db =
      10 * Math.log10(speech / music) -
      (separationDb ?? ducking.separationDb) -
      SEPARATION_MARGIN_DB;
    if (db >= 0) return;
    const first = Math.floor(start / STEP),
      last = Math.ceil(end / STEP),
      gap = previous ? first - previous.last : Infinity;
    if (previous && gap < attack + release)
      for (let n = 1; n < gap; n++)
        lower(previous.last + n, previous.db + ((db - previous.db) * n) / gap);
    for (let n = 1; n < attack; n++) lower(first - n, db * (1 - n / attack));
    for (let point = first; point <= last; point++) lower(point, db);
    for (let n = 1; n < release; n++) lower(last + n, db * (1 - n / release));
    previous = { last, db };
  });
  return (at) => {
    const point = Math.floor(at / STEP),
      rest = at / STEP - point;
    return points[point]! * (1 - rest) + points[point + 1]! * rest;
  };
}
/**
 * Squared samples of a ducked bed and of the sound above it in one speech range. They are summed in
 * steps of LEVEL_SAMPLES, whose first one can start before the range. Only the range counts: next
 * to it the music is louder.
 */
export interface DuckedLevels {
  readonly speech: Float64Array;
  readonly music: Float64Array;
}
function checkMusic(music: MusicBedRecipe, samples: number): void {
  boundedNumber(music.fadeInSamples, 0, MAX_SAMPLES, true);
  boundedNumber(music.fadeOutSamples, 0, MAX_SAMPLES, true);
  boundedNumber(music.gain ?? 1, 0, MAX_BED_GAIN);
  if (!music.ducking) return;
  boundedNumber(music.ducking.separationDb, 0, 60);
  boundedNumber(music.ducking.attackSamples, 1, MAX_SAMPLES, true);
  boundedNumber(music.ducking.releaseSamples, 1, MAX_SAMPLES, true);
  if (music.ducking.speech.length > 65536) throw new Error("Speech range budget exceeded.");
  let previous = 0;
  for (const { start, end, separationDb } of music.ducking.speech) {
    if (separationDb !== undefined) boundedNumber(separationDb, 0, 60);
    boundedNumber(start, previous, samples, true);
    boundedNumber(end, start + 1, samples, true);
    previous = end;
  }
}
/**
 * Writes the finished soundtrack of a timeline, whatever its number of clips and tracks.
 * Each source is decoded front to back and mixed straight into the file, so memory does not grow
 * with the timeline. A source that ends early leaves silence.
 *
 * Ducked music is decoded twice: once to measure it against the speech that is already in the
 * file, and once to add it. The result then has the levels of both in every speech range;
 * otherwise it is null.
 */
export async function writeAudioMix(
  r: AudioMixRecipe,
  options: AudioMixOptions,
): Promise<readonly DuckedLevels[] | null> {
  boundedNumber(r.samples, 1, MAX_SAMPLES, true);
  if (r.parts.length < 1 || r.parts.length > 2048) throw new Error("Audio mix budget exceeded.");
  for (const part of r.parts) {
    boundedNumber(part.samples, 1, r.samples, true);
    boundedNumber(part.outputStart, 0, r.samples - part.samples, true);
    boundedNumber(part.sourceStart, 0, MAX_SAMPLES - part.samples, true);
    boundedNumber(part.gain, 0, 4);
    checkFades(part, r.samples);
    localMediaPath(part.path);
  }
  const music = r.parts.filter((p) => p.music),
    bed = r.music;
  if (music.length && !bed) throw new Error("Music parts need the settings of their bed.");
  if (bed) checkMusic(bed, r.samples);
  const mix = MixFile.create(localMediaPath(r.output), r.samples, r.float === true);
  try {
    await decodeParts(
      r.parts.filter((p) => !p.music),
      options,
      (b) => mix.add(b.at, b.count, (i, channel) => b.value(i, channel)),
    );
    if (!music.length || !bed) return null;
    const start = Math.min(...music.map((p) => p.outputStart)),
      end = Math.max(...music.map((p) => p.outputStart + p.samples));
    const fade = (at: number) =>
      (bed.gain ?? 1) *
      (at - start < bed.fadeInSamples ? (at - start) / bed.fadeInSamples : 1) *
      (end - 1 - at < bed.fadeOutSamples ? (end - 1 - at) / bed.fadeOutSamples : 1);
    const ranges = bed.ducking?.speech ?? [],
      firstStep = (range: SampleRange) => Math.floor(range.start / LEVEL_SAMPLES);
    const measure = (b: UsedBlock, gain: (at: number) => number, into: readonly Float64Array[]) =>
      ranges.forEach((range, n) => {
        const until = Math.min(range.end, b.at + b.count),
          first = firstStep(range),
          sums = into[n]!;
        for (let at = Math.max(range.start, b.at); at < until; at++) {
          const g = gain(at),
            step = Math.floor(at / LEVEL_SAMPLES) - first;
          for (let channel = 0; channel < 2; channel++) {
            const sample = b.value(at - b.at, channel) * g;
            if (Number.isFinite(sample)) sums[step]! += sample * sample;
          }
        }
      });
    const speech = ranges.map((range) => mix.levels(range)),
      silent = () => speech.map((s) => new Float64Array(s.length));
    let gain = fade;
    const ducked = silent();
    if (bed.ducking && ranges.length) {
      const open = silent();
      await decodeParts(music, options, (b) => measure(b, fade, open));
      const power = (sums: Float64Array, { start, end }: SampleRange) =>
        sums.reduce((sum, step) => sum + step, 0) / (end - start);
      const duck = duckingCurve(
        r.samples,
        bed.ducking,
        ranges.map((range, n) => ({
          speech: power(speech[n]!, range),
          music: power(open[n]!, range),
        })),
      );
      gain = (at) => fade(at) * duck(at);
    }
    await decodeParts(music, options, (b) => {
      mix.add(b.at, b.count, (i, channel) => b.value(i, channel) * gain(b.at + i));
      measure(b, gain, ducked);
    });
    return ranges.length ? ranges.map((_, n) => ({ speech: speech[n]!, music: ducked[n]! })) : null;
  } finally {
    mix.close();
  }
}
/** Decodes every used source once and hands over the used samples of each part. */
async function decodeParts(
  parts: readonly AudioMixPart[],
  options: AudioMixOptions,
  use: (block: UsedBlock) => void,
): Promise<void> {
  const sources = new Map<string, AudioMixPart[]>();
  for (const part of parts) sources.set(part.path, [...(sources.get(part.path) ?? []), part]);
  for (const [path, parts] of sources) {
    const end = Math.max(...parts.map((p) => p.sourceStart + p.samples));
    let position = 0,
      rest = Buffer.alloc(0);
    await new FfmpegExecutor(1).execute(
      buildFfmpegArgs({
        input: {
          path,
          // A second more than needed: the limit applies before decoding.
          durationUs: BigInt(
            Math.min(1800000000, Math.ceil((end * 1000000) / MIX_SAMPLE_RATE) + 1000000),
          ),
        },
        output: {
          format: "f32le",
          maps: ["0:a:0"],
          audioEncoder: "pcm_f32le",
          sampleRate: MIX_SAMPLE_RATE,
          channels: 2,
          audioFilters: [{ kind: "presentation_clock" }],
        },
      }),
      {
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        ...(options.processGroup ? { processGroup: options.processGroup } : {}),
        maxStdoutBytes: (MAX_SAMPLES + MIX_SAMPLE_RATE) * 8,
        onStdout: (chunk) => {
          const data = rest.length ? Buffer.concat([rest, chunk]) : chunk,
            whole = data.length - (data.length % 8),
            block = data.subarray(0, whole);
          for (const part of parts) usedBlocks(part, block, position).forEach(use);
          position += whole / 8;
          rest = Buffer.from(data.subarray(whole));
        },
      },
    );
  }
}
