/**
 * Cuts one time range out of the extracted speech without reading the rest of it (US-303). Only
 * the exact samples of the range leave the server, so no player can sound what comes after it.
 */

/**
 * The derivation (US-128) whose `asr` file this module reads: its sample zero is time zero of the
 * source. Files of any other version are not used, until somebody has checked that they fit.
 */
export const SPEECH_DERIVATION = "us128-v1";
const SAMPLE_RATE = 16_000n;
const BYTES_PER_SAMPLE = 2;
const WAV_HEADER_BYTES = 44;
/** FFmpeg writes a filler and a metadata chunk before the samples, 114 bytes in all. */
export const MAX_SPEECH_HEADER_BYTES = 4096;
export const MAX_SPEECH_SLICE_US = 300_000_000n;

/** Part of an object whose whole size is known. */
export interface ObjectRange {
  readonly key: string;
  readonly start: number;
  /** After the last byte. */
  readonly end: number;
  readonly size: number;
}
export interface RangeObjectStorage {
  /** Exactly these bytes, or null when the object is missing. Anything else is an error. */
  readRange(range: ObjectRange, signal: AbortSignal): Promise<Uint8Array | null>;
}

export interface SpeechRange {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export interface PcmData {
  readonly start: number;
  readonly samples: number;
}

/** The first sample that is not before the time. Its own time is a multiple of 62.5 microseconds. */
export function sampleAt(us: bigint): number {
  return Number((us * SAMPLE_RATE + 999_999n) / 1_000_000n);
}

/**
 * Finds the samples of a complete mono 16-bit 16 kHz WAV file from its first bytes. Null for any
 * other file, for one that its own sizes do not describe, and for the 64-bit forms.
 */
export function pcmData(header: Uint8Array, objectBytes: number): PcmData | null {
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const text = (at: number) => String.fromCharCode(...header.subarray(at, at + 4));
  if (
    header.byteLength < 12 ||
    text(0) !== "RIFF" ||
    text(8) !== "WAVE" ||
    view.getUint32(4, true) + 8 !== objectBytes
  )
    return null;
  let format = false;
  for (let at = 12; at + 8 <= header.byteLength;) {
    const id = text(at),
      bytes = view.getUint32(at + 4, true),
      body = at + 8;
    if (body + bytes > objectBytes) return null;
    if (id === "data")
      return format && bytes > 0 && bytes % BYTES_PER_SAMPLE === 0
        ? { start: body, samples: bytes / BYTES_PER_SAMPLE }
        : null;
    if (id === "fmt ") {
      if (format || bytes < 16 || body + 16 > header.byteLength) return null;
      format =
        view.getUint16(body, true) === 1 &&
        view.getUint16(body + 2, true) === 1 &&
        view.getUint32(body + 4, true) === Number(SAMPLE_RATE) &&
        view.getUint32(body + 8, true) === Number(SAMPLE_RATE) * BYTES_PER_SAMPLE &&
        view.getUint16(body + 12, true) === BYTES_PER_SAMPLE &&
        view.getUint16(body + 14, true) === 16;
      if (!format) return null;
    }
    // Chunks start on even offsets.
    at = body + bytes + (bytes % 2);
  }
  return null;
}

/**
 * The samples in `[startUs, endUs)`, or null when the file does not hold all of them. A source
 * whose length is not a whole number of samples was rounded to the nearest one, so a range up to
 * the end of the source may miss a last sample that would start less than one sample before it.
 */
export function speechSamples(
  range: SpeechRange,
  data: PcmData,
  sourceDurationUs: bigint,
): { readonly first: number; readonly end: number } | null {
  const first = sampleAt(range.startUs),
    wanted = sampleAt(range.endUs);
  const end =
    range.endUs === sourceDurationUs && wanted === data.samples + 1 ? data.samples : wanted;
  return first < end && end <= data.samples ? { first, end } : null;
}

/** A complete WAV file with the shortest header, which every browser decodes. */
export function pcmWav(samples: Uint8Array): Uint8Array {
  const file = new Uint8Array(WAV_HEADER_BYTES + samples.byteLength),
    view = new DataView(file.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) file[at + i] = value.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, file.byteLength - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, Number(SAMPLE_RATE), true);
  view.setUint32(28, Number(SAMPLE_RATE) * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.byteLength, true);
  file.set(samples, WAV_HEADER_BYTES);
  return file;
}

/** Reads the header and then the samples. Null when the object cannot give the whole range. */
export async function readSpeechSlice(
  objects: RangeObjectStorage,
  speech: {
    readonly key: string;
    readonly byteSize: number;
    readonly sourceDurationUs: bigint;
  },
  range: SpeechRange,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  const { key, byteSize: size } = speech;
  if (size <= WAV_HEADER_BYTES) return null;
  const header = await objects.readRange(
    { key, start: 0, end: Math.min(size, MAX_SPEECH_HEADER_BYTES), size },
    signal,
  );
  const data = header === null ? null : pcmData(header, size);
  const samples = data === null ? null : speechSamples(range, data, speech.sourceDurationUs);
  if (data === null || samples === null) return null;
  signal.throwIfAborted();
  const bytes = await objects.readRange(
    {
      key,
      start: data.start + samples.first * BYTES_PER_SAMPLE,
      end: data.start + samples.end * BYTES_PER_SAMPLE,
      size,
    },
    signal,
  );
  return bytes === null ? null : pcmWav(bytes);
}
