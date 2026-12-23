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
}
export interface AudioMixRecipe {
  readonly parts: readonly AudioMixPart[];
  readonly samples: number;
  /** A new stereo 16-bit WAV file. */
  readonly output: string;
}
export interface AudioMixOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly processGroup?: "owned" | "supervised";
}
function wavHeader(samples: number): Buffer {
  const h = Buffer.alloc(HEADER),
    bytes = samples * 4;
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(HEADER - 8 + bytes, 4);
  h.write("WAVEfmt ", 8, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(2, 22);
  h.writeUInt32LE(MIX_SAMPLE_RATE, 24);
  h.writeUInt32LE(MIX_SAMPLE_RATE * 4, 28);
  h.writeUInt16LE(4, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(bytes, 40);
  return h;
}
/** Adds one decoded block, whose first sample is `position` in its source, to the part's place. */
function addBlock(fd: number, part: AudioMixPart, block: Buffer, position: number): void {
  const from = Math.max(position, part.sourceStart),
    until = Math.min(position + block.length / 8, part.sourceStart + part.samples);
  if (from >= until) return;
  const out = Buffer.alloc((until - from) * 4),
    at = HEADER + (part.outputStart + from - part.sourceStart) * 4;
  if (readSync(fd, out, 0, out.length, at) !== out.length) throw new Error("Truncated audio mix.");
  // At least one sample, so that even a one-sample part starts in silence.
  const ramp = Math.min(JOIN_RAMP_SAMPLES, Math.max(1, Math.floor(part.samples / 2)));
  for (let i = from; i < until; i++) {
    const n = i - part.sourceStart;
    let gain = part.gain;
    if (part.rampIn && n < ramp) gain *= n / ramp;
    if (part.rampOut && part.samples - 1 - n < ramp) gain *= (part.samples - 1 - n) / ramp;
    for (let channel = 0; channel < 2; channel++) {
      const to = (i - from) * 4 + channel * 2,
        sample = block.readFloatLE((i - position) * 8 + channel * 4) * gain * 32768,
        sum = out.readInt16LE(to) + (Number.isFinite(sample) ? Math.round(sample) : 0);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, sum)), to);
    }
  }
  writeSync(fd, out, 0, out.length, at);
}
/**
 * Writes the finished soundtrack of a timeline, whatever its number of clips and tracks.
 * Each source is decoded once, front to back, and mixed straight into the file, so memory does not
 * grow with the timeline. A source that ends early leaves silence.
 */
export async function writeAudioMix(r: AudioMixRecipe, options: AudioMixOptions): Promise<void> {
  boundedNumber(r.samples, 1, MAX_SAMPLES, true);
  if (r.parts.length < 1 || r.parts.length > 2048) throw new Error("Audio mix budget exceeded.");
  const sources = new Map<string, AudioMixPart[]>();
  for (const part of r.parts) {
    boundedNumber(part.samples, 1, r.samples, true);
    boundedNumber(part.outputStart, 0, r.samples - part.samples, true);
    boundedNumber(part.sourceStart, 0, MAX_SAMPLES - part.samples, true);
    boundedNumber(part.gain, 0, 4);
    const path = localMediaPath(part.path);
    sources.set(path, [...(sources.get(path) ?? []), part]);
  }
  const fd = openSync(localMediaPath(r.output), "wx+", 0o600);
  try {
    ftruncateSync(fd, HEADER + r.samples * 4);
    writeSync(fd, wavHeader(r.samples), 0, HEADER, 0);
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
            for (const part of parts) addBlock(fd, part, block, position);
            position += whole / 8;
            rest = Buffer.from(data.subarray(whole));
          },
        },
      );
    }
  } finally {
    closeSync(fd);
  }
}
