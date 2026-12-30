/** One source time range of the extracted speech, as the speech route of the API answers it. */

/** Source time [startUs, endUs), as canonical decimal microseconds. */
export interface SpeechRange {
  readonly startUs: string;
  readonly endUs: string;
}
/** A complete WAV file that holds the samples of one range and nothing after them. */
export interface SpeechSlice {
  readonly wav: Blob;
  /** Its place in the speech of the whole source. */
  readonly firstSample: number;
  readonly samples: number;
}

export const SPEECH_SAMPLE_RATE = 16_000;
/** The API refuses a longer range. */
export const MAX_SPEECH_US = 300_000_000n;
const HEADER_BYTES = 44;
const TIME = /^(?:0|[1-9][0-9]{0,11})$/;

/** The first sample that is not before the time. */
const sampleAt = (us: bigint) => Number((us * BigInt(SPEECH_SAMPLE_RATE) + 999_999n) / 1_000_000n);

/** The samples that a range has to hold, or null for a range that the API would refuse. */
export function speechSamples({ startUs, endUs }: SpeechRange) {
  if (!TIME.test(startUs) || !TIME.test(endUs)) return null;
  const start = BigInt(startUs),
    end = BigInt(endUs);
  if (end <= start || end - start > MAX_SPEECH_US) return null;
  const first = sampleAt(start),
    samples = sampleAt(end) - first;
  return samples > 0 ? { first, samples } : null;
}

/**
 * Whether a file of this size can hold the range. The speech of a source whose length is not a
 * whole number of samples was rounded, so its last sample may be missing.
 */
export function holdsRange(byteLength: number, samples: number): boolean {
  const missing = samples - (byteLength - HEADER_BYTES) / 2;
  return missing === 0 || (missing === 1 && samples > 1);
}

/** Reads an answer up to the size of its range. Null unless it is exactly the file that is due. */
export async function readSpeechSlice(
  response: Response,
  range: SpeechRange,
): Promise<SpeechSlice | null> {
  const due = speechSamples(range);
  if (
    !due ||
    !response.body ||
    response.status !== 200 ||
    response.headers.get("content-type") !== "audio/wav"
  )
    return null;
  const file = new Uint8Array(HEADER_BYTES + 2 * due.samples);
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > file.byteLength - size) return null;
      file.set(value, size);
      size += value.byteLength;
    }
  } finally {
    // Ends the transfer when it was cut off here, and does nothing after its end.
    await reader.cancel().catch(() => undefined);
  }
  if (!holdsRange(size, due.samples) || !isPcmWav(file.subarray(0, size))) return null;
  return {
    wav: new Blob([file.subarray(0, size)], { type: "audio/wav" }),
    firstSample: due.first,
    samples: (size - HEADER_BYTES) / 2,
  };
}

/** Mono 16-bit 16 kHz PCM behind the shortest header, whose sizes describe the whole file. */
function isPcmWav(file: Uint8Array): boolean {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const text = (at: number) => String.fromCharCode(...file.subarray(at, at + 4));
  return (
    text(0) === "RIFF" &&
    view.getUint32(4, true) === file.byteLength - 8 &&
    text(8) === "WAVE" &&
    text(12) === "fmt " &&
    view.getUint32(16, true) === 16 &&
    view.getUint16(20, true) === 1 &&
    view.getUint16(22, true) === 1 &&
    view.getUint32(24, true) === SPEECH_SAMPLE_RATE &&
    view.getUint32(28, true) === SPEECH_SAMPLE_RATE * 2 &&
    view.getUint16(32, true) === 2 &&
    view.getUint16(34, true) === 16 &&
    text(36) === "data" &&
    view.getUint32(40, true) === file.byteLength - HEADER_BYTES
  );
}
