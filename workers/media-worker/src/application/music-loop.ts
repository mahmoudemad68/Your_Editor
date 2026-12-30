/** Whether a declared loop repeats without a hole or a jump in level (US-414). A pack is untrusted,
 * and a wrong range is heard at every repetition. It cannot tell whether the harmony fits: whoever
 * reviews the pack listens for that. */
import { MUSIC_LOOP_LIMITS, type MusicLoop } from "@editagent/domain";

export const MUSIC_LOOP_RATE = 16_000;
const SECOND = 1_000_000n;
/** Larger differences between the second before the jump and the second after it are heard as one. */
const MAX_STEP_DB = 6;
/** No 50 ms next to a jump may be this far below the music around it. */
const MAX_DIP_DB = 12;
const WINDOW = MUSIC_LOOP_RATE / 20;
/** Below this there is no music to repeat. */
const SILENCE_DBFS = -60;
/** Music without a hole that a repetition needs after its start. */
const NEAR_US = 200_000n;

const samples = (us: bigint) => Number((us * BigInt(MUSIC_LOOP_RATE)) / SECOND);

/** Decodes a part of a track that passed validation, as the mix plays it: interleaved 16-bit stereo
 * samples at `MUSIC_LOOP_RATE`. */
export interface MusicSampler {
  sample(
    filePath: string,
    range: { readonly startUs: bigint; readonly lengthUs: bigint },
    signal: AbortSignal,
  ): Promise<Int16Array>;
}

/** Sums of squares from the start, so the energy of any part is one subtraction. The channels are
 * added as energy: opposite phases do not cancel each other for a listener. */
class Energy {
  readonly length: number;
  private readonly sums: Float64Array;
  constructor(sound: Int16Array) {
    this.length = sound.length >> 1;
    this.sums = new Float64Array(this.length + 1);
    for (let n = 0; n < this.length; n++)
      this.sums[n + 1] = this.sums[n]! + sound[2 * n]! ** 2 + sound[2 * n + 1]! ** 2;
  }
  of(from: number, to: number): number {
    return this.sums[to]! - this.sums[from]!;
  }
  /** The quietest window that lies in this part. It can start at every sample. */
  quietest(from: number, to: number): number {
    let least = Infinity;
    for (let end = from + WINDOW; end <= to; end++)
      least = Math.min(least, this.of(end - WINDOW, end));
    return least;
  }
}
const decibels = (energy: number, count: number) =>
  10 * Math.log10(energy / (2 * count) / 32768 ** 2 + 1e-12);

/**
 * `end` starts a second before the end of the loop and goes on for the tail. `start` is the second
 * from the start of the loop. A video cuts on its frames, so a repetition can leave the track at any
 * place of the tail, and goes on as far behind the start of the loop. Every window that is heard
 * around one of those cuts counts, also one with the cut inside.
 */
export function loopIsContinuous(end: Int16Array, start: Int16Array): boolean {
  const second = samples(SECOND),
    tail = samples(MUSIC_LOOP_LIMITS.tailUs),
    [out, back] = [new Energy(end), new Energy(start)];
  // A decoder may give a sample less, and no more than that.
  if (out.length < second + tail - 1 || back.length < second - 1) return false;
  const before = decibels(out.of(0, second), second),
    after = decibels(back.of(0, second - 1), second - 1),
    loud = (energy: number, music: number) => decibels(energy, WINDOW) >= music - MAX_DIP_DB;
  if (before <= SILENCE_DBFS || Math.abs(after - before) > MAX_STEP_DB) return false;
  let across = Infinity;
  for (let late = 0; late < tail; late++)
    for (let left = 1; left < WINDOW; left++) {
      const cut = second + late;
      across = Math.min(across, out.of(cut - left, cut) + back.of(late, late + WINDOW - left));
    }
  return (
    loud(out.quietest(0, second + tail - 1), before) &&
    loud(back.quietest(0, tail + samples(NEAR_US)), Math.max(before, after)) &&
    loud(across, before)
  );
}

export async function repeatsCleanly(
  { startUs, endUs }: MusicLoop,
  filePath: string,
  signal: AbortSignal,
  sampler: MusicSampler,
): Promise<boolean> {
  const part = (from: bigint, lengthUs: bigint) =>
    sampler.sample(filePath, { startUs: from, lengthUs }, signal);
  return loopIsContinuous(
    await part(endUs - SECOND, SECOND + MUSIC_LOOP_LIMITS.tailUs),
    await part(startUs, SECOND),
  );
}
