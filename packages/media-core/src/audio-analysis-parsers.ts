/** Decimal parsing with nearest microsecond, half away from zero. Never Number(seconds). */
export function decimalSecondsUs(text: string): bigint {
  const match = /^(-?)([0-9]{1,13})(?:\.([0-9]{1,12}))?$/.exec(text);
  if (!match) throw new Error("Malformed decimal timestamp.");
  const fraction = (match[3] ?? "").padEnd(7, "0");
  let us = BigInt(match[2]!) * 1000000n + BigInt(fraction.slice(0, 6));
  if (fraction[6]! >= "5") us++;
  if (us > 9223372036854775807n) throw new Error("Media time overflow.");
  return match[1] === "-" ? -us : us;
}
export interface SilenceRange {
  readonly startUs: string;
  readonly endUs: string;
}
export function parseSilence(text: string, durationUs: bigint): readonly SilenceRange[] {
  const ranges: SilenceRange[] = [];
  let start: bigint | undefined,
    previous = 0n;
  for (const line of text.split("\n")) {
    if (
      (line.includes("silence_start") && !line.includes("silence_start:")) ||
      (line.includes("silence_end") && !line.includes("silence_end:"))
    )
      throw new Error("Truncated silence diagnostic.");
    if (!line.includes("silence_start:") && !line.includes("silence_end:")) continue;
    if (line.includes("silence_start:")) {
      const value = /silence_start:\s*(-?[0-9]+(?:\.[0-9]+)?)(?:\s|$)/.exec(line)?.[1];
      if (!value || start !== undefined) throw new Error("Malformed silence start.");
      start = decimalSecondsUs(value);
      if (start < previous || start < 0n || start >= durationUs)
        throw new Error("Invalid silence start.");
    } else {
      const match =
        /silence_end:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*\|\s*silence_duration:\s*([0-9]+(?:\.[0-9]+)?)(?:\s|$)/.exec(
          line,
        );
      if (!match || start === undefined) throw new Error("Malformed silence end.");
      const end = decimalSecondsUs(match[1]!);
      if (end <= start || end > durationUs || abs(end - start - decimalSecondsUs(match[2]!)) > 100n)
        throw new Error("Invalid silence range.");
      ranges.push({ startUs: start.toString(), endUs: end.toString() });
      previous = end;
      start = undefined;
    }
  }
  // Only a successful, duration-verified decode may close a valid trailing start.
  if (start !== undefined) ranges.push({ startUs: start.toString(), endUs: durationUs.toString() });
  return ranges;
}
function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}
function measurement(text: string | undefined, min: number, max: number): number {
  if (text === undefined || !/^-?[0-9]+(?:\.[0-9]+)?$/.test(text))
    throw new Error("Missing/malformed EBU R128 measurement.");
  const number = Number(text);
  if (!Number.isFinite(number) || number < min || number > max)
    throw new Error("Invalid EBU R128 measurement.");
  return number;
}
const SHORT_TERM_WINDOW_US = 3000000n;
/**
 * Slack when comparing two printed FFmpeg times. FFmpeg 6 prints six significant digits, so from
 * 1,000 s each time is off by up to 5 ms, and a measurement is stamped with its last sample, one
 * sample before its window ends. Measurements are 100 ms apart, so this never hides a whole one.
 */
const STAMP_TOLERANCE_US = 11000n;
/**
 * True when the 3-second window ending at a measurement holds only detected silence.
 *
 * FFmpeg keeps a running energy sum. Once sound has left the window, rounding can leave the sum
 * below zero, printed as `nan` (or `-inf` if it cancels to exactly zero). Only then does a
 * nonfinite value mean silence. A NaN or infinite sample also prints `nan`, for the rest of the
 * file, but is never part of a silence range, so the measurements whose window holds it fail here.
 */
function silentWindows(silence: readonly SilenceRange[]): (at: bigint) => boolean {
  const ranges = silence
    .map(({ startUs, endUs }) => ({
      start: BigInt(startUs) - STAMP_TOLERANCE_US,
      end: BigInt(endUs) + STAMP_TOLERANCE_US,
    }))
    .filter(({ start, end }) => end - start >= SHORT_TERM_WINDOW_US);
  return (at) => ranges.some(({ start, end }) => at - SHORT_TERM_WINDOW_US >= start && at <= end);
}
export interface LoudnessSummary {
  integratedLufs: number;
  loudnessRangeLu: number;
  truePeakDbtp: number;
}
/** FFmpeg prints this summary for any length of sound, with no time series below 100 ms. */
export function parseLoudnessSummary(text: string): LoudnessSummary {
  const summary = text.slice(text.lastIndexOf("Summary:"));
  if (!text.includes("Summary:")) throw new Error("Missing EBU summary.");
  return {
    integratedLufs: measurement(/\bI:\s*(\S+)\s+LUFS/.exec(summary)?.[1], -200, 100),
    loudnessRangeLu: measurement(/\bLRA:\s*(\S+)\s+LU/.exec(summary)?.[1], 0, 200),
    // Digital silence has a mathematically -infinite true peak; canonical floor -200 dBTP.
    truePeakDbtp: /Peak:\s*-inf\s+dBFS/.test(summary)
      ? -200
      : measurement(/Peak:\s*(\S+)\s+dBFS/.exec(summary)?.[1], -200, 100),
  };
}
/**
 * At most one short-term point per started second: ceil(durationUs / 1 s), so 1,800 for the
 * 30-minute maximum, the limit of the published 1.1.0 and 1.2.0 contracts.
 *
 * FFmpeg stamps a measurement with its last sample, which is always before the end of the stream.
 * FFmpeg 6 prints six significant digits, so from 100 s the last stamp of a whole-second stream
 * (1799.99998) reads as the duration itself (1800). It still measures the last second.
 */
export function parseLoudness(
  text: string,
  durationUs: bigint,
  /** From `parseSilence` on the same decode. Without it, every nonfinite value fails. */
  silence: readonly SilenceRange[] = [],
): {
  loudness: LoudnessSummary;
  shortTermLoudness: { atUs: string; lufs: number }[];
} {
  const isSilent = silentWindows(silence);
  const loudness = parseLoudnessSummary(text);
  const shortTermLoudness: { atUs: string; lufs: number }[] = [];
  const finalBucket = (durationUs - 1n) / 1000000n;
  let lastAt = 0n;
  let lastBucket = -1n;
  for (const line of text.split("\n")) {
    const match = /\bt:\s*(\S+).*\bS:\s*(\S+)\s+I:/.exec(line);
    if (!match) continue;
    const at = decimalSecondsUs(match[1]!);
    // Checked on every measurement, not only the stored ones, so a bad sample cannot fall between.
    const nonfinite = match[2] === "nan" || match[2] === "-inf";
    if (nonfinite && !isSilent(at)) throw new Error("Nonfinite EBU R128 measurement.");
    if (at < 0n || at > durationUs) throw new Error("Invalid short-term time.");
    // Forward-only time inside the duration is what bounds the number of points.
    if (at < lastAt) throw new Error("Unordered short-term output.");
    lastAt = at;
    const started = at / 1000000n;
    const bucket = started > finalBucket ? finalBucket : started;
    if (bucket !== lastBucket) {
      shortTermLoudness.push({
        atUs: at.toString(),
        lufs: nonfinite ? -200 : measurement(match[2], -200, 100),
      });
      lastBucket = bucket;
    }
  }
  if (durationUs >= 100000n && shortTermLoudness.length === 0)
    throw new Error("Missing short-term loudness measurements.");
  // The analyzer validates the duration first; this holds for any other caller.
  if (shortTermLoudness.length > 1800) throw new Error("Unbounded short-term output.");
  return { loudness, shortTermLoudness };
}
/** Streaming mono PCM float buckets; at most one read chunk plus 18,000 output buckets. */
export class PcmBuckets {
  private pending = Buffer.alloc(0);
  private samples = 0;
  private count = 0;
  private sum = 0;
  private min = Infinity;
  private max = -Infinity;
  readonly energyCurve: { atUs: string; rmsDbfs: number }[] = [];
  readonly waveformPeaks: { atUs: string; minimum: number; maximum: number }[] = [];
  readonly bucketSamples: number;
  constructor(
    readonly rate: number,
    readonly bucketUs: bigint,
    readonly durationUs: bigint,
  ) {
    this.bucketSamples = Number((bucketUs * BigInt(rate)) / 1000000n);
    if (this.bucketSamples < 1 || durationUs <= 0n)
      throw new Error("Invalid PCM bucket configuration.");
  }
  push(chunk: Buffer): void {
    const data = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let at = 0;
    for (; at + 4 <= data.length; at += 4) {
      const sample = data.readFloatLE(at);
      if (!Number.isFinite(sample)) throw new Error("Nonfinite PCM sample.");
      if (this.samples >= Number((this.durationUs * BigInt(this.rate) + 999999n) / 1000000n))
        throw new Error("PCM exceeds declared duration.");
      this.count++;
      this.samples++;
      this.sum += sample * sample;
      this.min = Math.min(this.min, sample);
      this.max = Math.max(this.max, sample);
      if (this.count === this.bucketSamples) this.flush();
    }
    this.pending = Buffer.from(data.subarray(at));
  }
  finish(): void {
    if (
      this.pending.length ||
      Math.abs(this.samples - Number((this.durationUs * BigInt(this.rate)) / 1000000n)) > 1
    )
      throw new Error("Truncated or inconsistent PCM duration.");
    if (this.count) this.flush();
  }
  private flush(): void {
    if (this.energyCurve.length >= 18000) throw new Error("Energy point bound exceeded.");
    const atUs = ((BigInt(this.samples - this.count) * 1000000n) / BigInt(this.rate)).toString();
    this.energyCurve.push({
      atUs,
      rmsDbfs: Math.max(
        -200,
        Math.min(0, this.sum === 0 ? -200 : 10 * Math.log10(this.sum / this.count)),
      ),
    });
    this.waveformPeaks.push({
      atUs,
      minimum: Math.max(-1, Math.min(1, this.min)),
      maximum: Math.max(-1, Math.min(1, this.max)),
    });
    this.count = 0;
    this.sum = 0;
    this.min = Infinity;
    this.max = -Infinity;
  }
}
