import { openSync, closeSync, ftruncateSync, readSync, writeSync } from "node:fs";

export const MIX_SAMPLE_RATE = 48000;
const HEADER = 44;
/** 5 ms. The limiter sees a peak this long before it plays, and starts to lower the gain. */
const LOOKAHEAD = 240;
/** Per sample; about 60 ms to come most of the way back after a peak. */
const RELEASE = 1 - Math.exp(-1 / (0.06 * MIX_SAMPLE_RATE));

/** Levels over time are kept in steps of 10 ms. */
export const LEVEL_SAMPLES = 480;
const levelsFor = (samples: number) => new Float64Array(Math.ceil(samples / LEVEL_SAMPLES));

/** Output range [start, end) in samples per channel. */
export interface SampleRange {
  readonly start: number;
  readonly end: number;
}
/** 32-bit float or 16-bit stereo samples in one WAV file, read and written in place. */
export class MixFile {
  private readonly sampleBytes: 2 | 4;
  private constructor(
    private readonly fd: number,
    private readonly samples: number,
    private readonly float: boolean,
  ) {
    this.sampleBytes = float ? 4 : 2;
  }
  /** A new, silent file. */
  static create(path: string, samples: number, float: boolean): MixFile {
    const file = new MixFile(openSync(path, "wx+", 0o600), samples, float);
    file.clear();
    return file;
  }
  /** A float file that `create` made. */
  static open(path: string, samples: number): MixFile {
    return new MixFile(openSync(path, "r+"), samples, true);
  }
  close(): void {
    closeSync(this.fd);
  }
  private clear(): void {
    const { fd, samples } = this;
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
  /** Changes a float file in place. */
  scale(gain: number): void {
    for (let from = 0; from < this.samples; from += MIX_SAMPLE_RATE) {
      const block = this.read(from, Math.min(MIX_SAMPLE_RATE, this.samples - from));
      for (let at = 0; at < block.length; at += 4)
        block.writeFloatLE(block.readFloatLE(at) * gain, at);
      writeSync(this.fd, block, 0, block.length, HEADER + from * 8);
    }
  }
  /**
   * Adds this float file to `target` with one gain for all of it. Only where a sample would pass
   * the ceiling the gain dips, for both channels together. Returns the mean squared gain per step.
   */
  limitInto(target: MixFile, gain: number, ceiling: number): Float64Array {
    const applied = levelsFor(this.samples);
    const gains = new LimiterGains();
    let input: Buffer = Buffer.alloc(0),
      ready: number[] = [],
      written = 0;
    // The gain of a sample is known once the limiter has seen LOOKAHEAD - 1 samples after it.
    for (let i = 0; i < this.samples + LOOKAHEAD - 1; i++) {
      const at = i % MIX_SAMPLE_RATE;
      if (at === 0 && i < this.samples)
        input = this.read(i, Math.min(MIX_SAMPLE_RATE, this.samples - i));
      const peak =
        i < this.samples
          ? gain *
            Math.max(Math.abs(input.readFloatLE(at * 8)), Math.abs(input.readFloatLE(at * 8 + 4)))
          : 0;
      const next = gains.push(peak > ceiling ? ceiling / peak : 1);
      if (i < LOOKAHEAD - 1) continue;
      ready.push(next);
      if (ready.length < MIX_SAMPLE_RATE && written + ready.length < this.samples) continue;
      const block = this.read(written, ready.length),
        limited = ready;
      target.add(
        written,
        limited.length,
        (n, channel) => block.readFloatLE(n * 8 + channel * 4) * gain * limited[n]!,
      );
      for (let n = 0; n < limited.length; n++)
        applied[Math.floor((written + n) / LEVEL_SAMPLES)]! +=
          (gain * limited[n]!) ** 2 / LEVEL_SAMPLES;
      written += limited.length;
      ready = [];
    }
    return applied;
  }
  /** Sum of the squared samples of every step. */
  levels(): Float64Array {
    const levels = levelsFor(this.samples);
    for (let from = 0; from < this.samples; from += MIX_SAMPLE_RATE) {
      const block = this.read(from, Math.min(MIX_SAMPLE_RATE, this.samples - from));
      for (let at = 0; at < block.length; at += this.sampleBytes)
        levels[Math.floor((from + Math.floor(at / this.sampleBytes / 2)) / LEVEL_SAMPLES)]! +=
          this.sample(block, at) ** 2;
    }
    return levels;
  }
  private sample(block: Buffer, at: number): number {
    return this.float ? block.readFloatLE(at) : block.readInt16LE(at) / 32768;
  }
  /** Mean over the range of the summed channel power. */
  power({ start, end }: SampleRange): number {
    let sum = 0;
    for (let from = start; from < end; from += MIX_SAMPLE_RATE) {
      const block = this.read(from, Math.min(MIX_SAMPLE_RATE, end - from));
      for (let at = 0; at < block.length; at += this.sampleBytes)
        sum += this.sample(block, at) ** 2;
    }
    return sum / (end - start);
  }
}
/**
 * Gain curve of a look-ahead limiter. It takes the gain that sample i needs and returns that of
 * sample i - LOOKAHEAD + 1: the mean of LOOKAHEAD window minima, every one of which contains that
 * sample. So the curve is smooth and never above what a sample needs.
 */
class LimiterGains {
  private count = 0;
  /** Needed gain, with a slow return after a peak. */
  private held = 1;
  /** Ascending candidates for the minimum of the current window, as a ring. */
  private readonly values = new Float64Array(LOOKAHEAD);
  private readonly positions = new Float64Array(LOOKAHEAD);
  private head = 0;
  private size = 0;
  private readonly minima = new Float64Array(LOOKAHEAD).fill(1);
  private sum = LOOKAHEAD;
  push(needed: number): number {
    const { values, positions, minima } = this,
      i = this.count++;
    this.held = Math.min(needed, this.held + (1 - this.held) * RELEASE);
    if (this.size && positions[this.head]! <= i - LOOKAHEAD) {
      this.head = (this.head + 1) % LOOKAHEAD;
      this.size--;
    }
    while (this.size && values[(this.head + this.size - 1) % LOOKAHEAD]! >= this.held) this.size--;
    const tail = (this.head + this.size++) % LOOKAHEAD;
    values[tail] = this.held;
    positions[tail] = i;
    const minimum = values[this.head]!,
      slot = i % LOOKAHEAD;
    this.sum += minimum - minima[slot]!;
    minima[slot] = minimum;
    return Math.min(1, this.sum / LOOKAHEAD);
  }
}
