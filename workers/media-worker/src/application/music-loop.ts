/** Whether a declared loop repeats without a hole or a jump in level (US-414). A pack is untrusted,
 * and a wrong range is heard at every repetition. It cannot tell whether the harmony fits: whoever
 * reviews the pack listens for that. */
import { MUSIC_LOOP_LIMITS, type MusicLoop } from "@editagent/domain";

export const MUSIC_LOOP_RATE = 16_000;
const SECOND = 1_000_000n;
/** Larger differences between the second before the jump and the second after it are heard as one. */
const MAX_STEP_DB = 6;
/** No 50 ms next to the jump may be this far below the second before it. */
const MAX_DIP_DB = 12;
const STEP = MUSIC_LOOP_RATE / 20;
/** Below this there is no music to repeat. */
const SILENCE_DBFS = -60;

const samples = (us: bigint) => Number((us * BigInt(MUSIC_LOOP_RATE)) / SECOND);
const decibels = (sound: Int16Array) =>
  10 * Math.log10(sound.reduce((sum, x) => sum + x * x, 0) / sound.length / 32768 ** 2 + 1e-12);

/** Decodes a part of a track that passed validation, as 16-bit mono samples at `MUSIC_LOOP_RATE`. */
export interface MusicSampler {
  sample(
    filePath: string,
    range: { readonly startUs: bigint; readonly lengthUs: bigint },
    signal: AbortSignal,
  ): Promise<Int16Array>;
}

/** `end` starts a second before the end of the loop and `start` at its start. Both go on for at least
 * as long as the next frame of a video can take. */
export function loopIsContinuous(end: Int16Array, start: Int16Array): boolean {
  const second = samples(SECOND),
    near = samples(MUSIC_LOOP_LIMITS.tailUs);
  // A decoder may give a sample less, and no more than that.
  if (end.length < second + near - 1 || start.length < second - 1) return false;
  const before = decibels(end.subarray(0, second)),
    dips = (sound: Int16Array) =>
      Array.from({ length: near / STEP }, (_, n) => sound.subarray(n * STEP, (n + 1) * STEP)).some(
        (part) => decibels(part) < before - MAX_DIP_DB,
      );
  return (
    before > SILENCE_DBFS &&
    Math.abs(decibels(start.subarray(0, second)) - before) <= MAX_STEP_DB &&
    !dips(start) &&
    !dips(end.subarray(second))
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
