import { openSync, closeSync, ftruncateSync, readSync, writeSync } from "node:fs";
import { boundedNumber, buildFfmpegArgs, localMediaPath } from "./ffmpeg-builder.js";
import { FfmpegExecutor } from "./ffmpeg-executor.js";

export const MIX_SAMPLE_RATE = 48000;
/** 5 ms, the same ramp the cut recipe uses. */
export const JOIN_RAMP_SAMPLES = 240;
const MAX_SAMPLES = 1800 * MIX_SAMPLE_RATE;
const HEADER = 44;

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
  /** Part of the music bed: `AudioMixRecipe.music` applies to it. */
  readonly music?: boolean;
}
/** Output range [start, end) in samples per channel. */
export interface SampleRange {
  readonly start: number;
  readonly end: number;
}
export interface MusicBedRecipe {
  /** Fades at the start and the end of the whole bed. */
  readonly fadeInSamples: number;
  readonly fadeOutSamples: number;
  readonly ducking: {
    /** Required level of the music below the other sound in every speech range. */
    readonly separationDb: number;
    readonly attackSamples: number;
    readonly releaseSamples: number;
    /** Ascending and disjoint. */
    readonly speech: readonly SampleRange[];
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
  readonly processGroup?: "owned" | "supervised";
}
/** 32-bit float or 16-bit stereo samples in one WAV file, read and written in place. */
class MixFile {
  private readonly sampleBytes: 2 | 4;
  constructor(
    private readonly fd: number,
    private readonly samples: number,
    private readonly float: boolean,
  ) {
    this.sampleBytes = float ? 4 : 2;
    ftruncateSync(fd, HEADER + samples * this.sampleBytes * 2);
    writeSync(fd, this.header(), 0, HEADER, 0);
  }
  private header(): Buffer {
    const h = Buffer.alloc(HEADER),
      frame = this.sampleBytes * 2,
      bytes = this.samples * frame;
    h.write("RIFF", 0, "latin1");
    h.writeUInt32LE(HEADER - 8 + bytes, 4);
    h.write("WAVEfmt ", 8, "latin1");
    h.writeUInt32LE(16, 16);
    h.writeUInt16LE(this.float ? 3 : 1, 20);
    h.writeUInt16LE(2, 22);
    h.writeUInt32LE(MIX_SAMPLE_RATE, 24);
    h.writeUInt32LE(MIX_SAMPLE_RATE * frame, 28);
    h.writeUInt16LE(frame, 32);
    h.writeUInt16LE(this.sampleBytes * 8, 34);
    h.write("data", 36, "latin1");
    h.writeUInt32LE(bytes, 40);
    return h;
  }
  private read(from: number, count: number): Buffer {
    const block = Buffer.alloc(count * this.sampleBytes * 2),
      at = HEADER + from * this.sampleBytes * 2;
    if (readSync(this.fd, block, 0, block.length, at) !== block.length)
      throw new Error("Truncated audio mix.");
    return block;
  }
  /** Adds `value(index, channel)`, full scale 1, to `count` samples from `from`. */
  add(from: number, count: number, value: (index: number, channel: number) => number): void {
    const block = this.read(from, count);
    for (let i = 0; i < count; i++)
      for (let channel = 0; channel < 2; channel++) {
        const at = (i * 2 + channel) * this.sampleBytes,
          raw = value(i, channel),
          sample = Number.isFinite(raw) ? raw : 0;
        if (this.float) block.writeFloatLE(block.readFloatLE(at) + sample, at);
        else {
          const sum = block.readInt16LE(at) + Math.round(sample * 32768);
          block.writeInt16LE(Math.max(-32768, Math.min(32767, sum)), at);
        }
      }
    writeSync(this.fd, block, 0, block.length, HEADER + from * this.sampleBytes * 2);
  }
  /** Mean over the range of the summed channel power. */
  power({ start, end }: SampleRange): number {
    let sum = 0;
    for (let from = start; from < end; from += MIX_SAMPLE_RATE) {
      const block = this.read(from, Math.min(MIX_SAMPLE_RATE, end - from));
      for (let at = 0; at < block.length; at += this.sampleBytes)
        sum += (this.float ? block.readFloatLE(at) : block.readInt16LE(at) / 32768) ** 2;
    }
    return sum / (end - start);
  }
}
/** The part of one decoded block, whose first sample is `position` in its source, that is used. */
interface UsedBlock {
  /** Position in the mix, and length. */
  readonly at: number;
  readonly count: number;
  /** Sample with the part's own gain and join ramps. */
  value(index: number, channel: number): number;
}
function usedBlock(part: AudioMixPart, block: Buffer, position: number): UsedBlock | null {
  const from = Math.max(position, part.sourceStart),
    until = Math.min(position + block.length / 8, part.sourceStart + part.samples);
  if (from >= until) return null;
  // At least one sample, so that even a one-sample part starts in silence.
  const ramp = Math.min(JOIN_RAMP_SAMPLES, Math.max(1, Math.floor(part.samples / 2)));
  return {
    at: part.outputStart + from - part.sourceStart,
    count: until - from,
    value(index, channel) {
      const n = from + index - part.sourceStart;
      let gain = part.gain;
      if (part.rampIn && n < ramp) gain *= n / ramp;
      if (part.rampOut && part.samples - 1 - n < ramp) gain *= (part.samples - 1 - n) / ramp;
      return block.readFloatLE((from + index - position) * 8 + channel * 4) * gain;
    },
  };
}

/** Control points of the ducking curve, 1 ms apart, with straight lines between them. */
const STEP = 48;
/** Speech below this power is not audible, for example from a muted clip, and ducks nothing. */
const AUDIBLE_POWER = 1e-6;
/** The encoder and the 16-bit file move levels a little; the required separation has to survive. */
const SEPARATION_MARGIN_DB = 1;
/**
 * Gain that keeps the music at the required distance in each speech range. It falls before the
 * range and is fully down at its first sample, then holds until its end.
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
  ducking.speech.forEach(({ start, end }, i) => {
    const { speech, music } = levels[i]!;
    if (speech < AUDIBLE_POWER || music === 0) return;
    const db = 10 * Math.log10(speech / music) - ducking.separationDb - SEPARATION_MARGIN_DB;
    if (db >= 0) return;
    const first = Math.floor(start / STEP),
      last = Math.ceil(end / STEP),
      attack = Math.ceil(ducking.attackSamples / STEP),
      release = Math.ceil(ducking.releaseSamples / STEP);
    for (let n = 1; n < attack; n++) lower(first - n, db * (1 - n / attack));
    for (let point = first; point <= last; point++) lower(point, db);
    for (let n = 1; n < release; n++) lower(last + n, db * (1 - n / release));
  });
  return (at) => {
    const point = Math.floor(at / STEP),
      rest = at / STEP - point;
    return points[point]! * (1 - rest) + points[point + 1]! * rest;
  };
}
function checkMusic(music: MusicBedRecipe, samples: number): void {
  boundedNumber(music.fadeInSamples, 0, MAX_SAMPLES, true);
  boundedNumber(music.fadeOutSamples, 0, MAX_SAMPLES, true);
  if (!music.ducking) return;
  boundedNumber(music.ducking.separationDb, 0, 60);
  boundedNumber(music.ducking.attackSamples, 1, MAX_SAMPLES, true);
  boundedNumber(music.ducking.releaseSamples, 1, MAX_SAMPLES, true);
  if (music.ducking.speech.length > 65536) throw new Error("Speech range budget exceeded.");
  let previous = 0;
  for (const { start, end } of music.ducking.speech) {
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
 * file, and once to add it.
 */
export async function writeAudioMix(r: AudioMixRecipe, options: AudioMixOptions): Promise<void> {
  boundedNumber(r.samples, 1, MAX_SAMPLES, true);
  if (r.parts.length < 1 || r.parts.length > 2048) throw new Error("Audio mix budget exceeded.");
  for (const part of r.parts) {
    boundedNumber(part.samples, 1, r.samples, true);
    boundedNumber(part.outputStart, 0, r.samples - part.samples, true);
    boundedNumber(part.sourceStart, 0, MAX_SAMPLES - part.samples, true);
    boundedNumber(part.gain, 0, 4);
    localMediaPath(part.path);
  }
  const music = r.parts.filter((p) => p.music),
    bed = r.music;
  if (music.length && !bed) throw new Error("Music parts need the settings of their bed.");
  if (bed) checkMusic(bed, r.samples);
  const fd = openSync(localMediaPath(r.output), "wx+", 0o600);
  try {
    const mix = new MixFile(fd, r.samples, r.float === true);
    await decodeParts(
      r.parts.filter((p) => !p.music),
      options,
      (b) => mix.add(b.at, b.count, (i, channel) => b.value(i, channel)),
    );
    if (!music.length || !bed) return;
    const start = Math.min(...music.map((p) => p.outputStart)),
      end = Math.max(...music.map((p) => p.outputStart + p.samples));
    const fade = (at: number) =>
      (at - start < bed.fadeInSamples ? (at - start) / bed.fadeInSamples : 1) *
      (end - 1 - at < bed.fadeOutSamples ? (end - 1 - at) / bed.fadeOutSamples : 1);
    let duck: ((at: number) => number) | null = null;
    if (bed.ducking?.speech.length) {
      const ranges = bed.ducking.speech,
        energy = new Float64Array(ranges.length);
      await decodeParts(music, options, (b) => {
        ranges.forEach((range, n) => {
          const until = Math.min(range.end, b.at + b.count);
          for (let at = Math.max(range.start, b.at); at < until; at++) {
            const gain = fade(at);
            for (let channel = 0; channel < 2; channel++) {
              const sample = b.value(at - b.at, channel) * gain;
              if (Number.isFinite(sample)) energy[n]! += sample * sample;
            }
          }
        });
      });
      duck = duckingCurve(
        r.samples,
        bed.ducking,
        ranges.map((range, n) => ({
          speech: mix.power(range),
          music: energy[n]! / (range.end - range.start),
        })),
      );
    }
    await decodeParts(music, options, (b) =>
      mix.add(b.at, b.count, (i, channel) => {
        const at = b.at + i;
        return b.value(i, channel) * fade(at) * (duck ? duck(at) : 1);
      }),
    );
  } finally {
    closeSync(fd);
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
          for (const part of parts) {
            const used = usedBlock(part, block, position);
            if (used) use(used);
          }
          position += whole / 8;
          rest = Buffer.from(data.subarray(whole));
        },
      },
    );
  }
}
