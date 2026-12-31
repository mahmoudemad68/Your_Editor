/** Deterministic sound synthesis for the starter pack. Plain arithmetic, no samples, no input. */
import { Buffer } from "node:buffer";

export const SAMPLE_RATE = 48_000;
const TAU = 2 * Math.PI;

/** mulberry32: the same seed gives the same noise on every machine. */
export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const hertz = (note) => 440 * 2 ** ((note - 69) / 12);

/** Two channels. Sound past the end wraps to the start, so a bed loops without a seam. */
class Mix {
  constructor(seconds) {
    this.length = Math.round(seconds * SAMPLE_RATE);
    this.left = new Float64Array(this.length);
    this.right = new Float64Array(this.length);
  }

  add(at, seconds, pan, sound) {
    const start = Math.round(at * SAMPLE_RATE);
    const count = Math.round(seconds * SAMPLE_RATE);
    for (let i = 0; i < count; i++) {
      const value = sound(i / SAMPLE_RATE);
      const index = (start + i) % this.length;
      this.left[index] += value * (1 - pan);
      this.right[index] += value * (1 + pan);
    }
  }

  /** Interleaved signed 16-bit samples with a fixed peak. */
  pcm(peak) {
    let highest = 0;
    for (const channel of [this.left, this.right])
      for (const value of channel) highest = Math.max(highest, Math.abs(value));
    const scale = highest === 0 ? 0 : (peak * 32767) / highest;
    const samples = new Int16Array(this.length * 2);
    for (let i = 0; i < this.length; i++) {
      samples[2 * i] = Math.round(this.left[i] * scale);
      samples[2 * i + 1] = Math.round(this.right[i] * scale);
    }
    return Buffer.from(samples.buffer);
  }
}

const bedBars = ({ bpm, chords }) => chords.length * Math.ceil(24 / ((240 / bpm) * chords.length));

/** Every repetition but the last: the chords return there, and the bed goes on behind the loop. */
export const bedLoop = ({ bpm, chords }) => ({
  startUs: 0,
  endUs: Math.round((bedBars({ bpm, chords }) - chords.length) * (240 / bpm) * 1e6),
});

/** A bed of whole four-beat bars, at least 24 seconds long. Chords are [root, ...intervals]. */
export function musicBed({ bpm, chords, arp, drums, brightness, seed }) {
  const beat = 60 / bpm;
  const bar = 4 * beat;
  const bars = bedBars({ bpm, chords });
  const mix = new Mix(bars * bar);
  const noise = random(seed);
  for (let index = 0; index < bars; index++) {
    const at = index * bar;
    const [root, ...intervals] = chords[index % chords.length];
    for (const [voice, interval] of [0, ...intervals].entries()) {
      const frequency = hertz(root + 12 + interval);
      const length = bar * 1.25;
      mix.add(at, length, voice % 2 === 0 ? -0.3 : 0.3, (t) => {
        const envelope = Math.min(1, t / (bar * 0.2)) * Math.min(1, (length - t) / (bar * 0.25));
        return (
          0.16 *
          envelope *
          (Math.sin(TAU * frequency * t) +
            Math.sin(TAU * frequency * 1.003 * t) +
            brightness * Math.sin(TAU * frequency * 2 * t))
        );
      });
    }
    for (let step = 0; step < 2; step++)
      mix.add(at + step * 2 * beat, 2 * beat, 0, (t) => {
        const frequency = hertz(root - 12);
        return 0.4 * Math.min(1, t * 100) * Math.exp(-1.5 * t) * Math.sin(TAU * frequency * t);
      });
    for (let step = 0; step < arp; step++) {
      const tones = [0, ...intervals, 12];
      const frequency = hertz(root + 24 + tones[(step * 2 + index) % tones.length]);
      mix.add(at + (step * bar) / arp, 0.8, step % 2 === 0 ? 0.5 : -0.5, (t) => {
        const tone = Math.sin(TAU * frequency * t) + brightness * Math.sin(TAU * 3 * frequency * t);
        return 0.14 * Math.min(1, t * 400) * Math.exp(-6 * t) * tone;
      });
    }
    if (!drums) continue;
    for (let step = 0; step < 4; step++) {
      if (step % 2 === 0)
        mix.add(at + step * beat, 0.25, 0, (t) => {
          return 0.7 * Math.exp(-14 * t) * Math.sin(TAU * (45 * t + 5 * (1 - Math.exp(-30 * t))));
        });
      mix.add(at + (step + 0.5) * beat, 0.06, 0.2, (t) => {
        return 0.08 * Math.exp(-70 * t) * (2 * noise() - 1);
      });
    }
  }
  return mix.pcm(0.5);
}

/** tone sweeps from `from` to `to` hertz, noise is mixed in, and `repeat` plays it again. */
export function soundEffect({ seconds, from, to, noise, decay, attack = 0.002, repeat = 1, seed }) {
  const mix = new Mix(seconds * repeat);
  const next = random(seed);
  for (let turn = 0; turn < repeat; turn++) {
    let phase = 0;
    let smooth = 0;
    mix.add(turn * seconds, seconds, 0, (t) => {
      const progress = t / seconds;
      phase += (TAU * from * (to / from) ** progress) / SAMPLE_RATE;
      // The noise follows the sweep through a one-pole low-pass filter.
      const cutoff = Math.min(1, (from * (to / from) ** progress) / 6000);
      smooth += cutoff * (2 * next() - 1 - smooth);
      const envelope =
        Math.min(1, t / attack) * Math.exp(-decay * t) * Math.min(1, (seconds - t) / 0.005);
      return envelope * ((1 - noise) * Math.sin(phase) + noise * smooth);
    });
  }
  return mix.pcm(0.7);
}
