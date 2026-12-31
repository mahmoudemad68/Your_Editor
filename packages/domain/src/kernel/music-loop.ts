/** The loop of a track (US-414), for the registry that stores it and the selection that cuts it. */

/** The part of a track that can repeat, in integer microseconds of the file. A person chose it by ear
 * and the import measured both sides of the jump. */
export interface MusicLoop {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
export const MUSIC_LOOP_LIMITS = Object.freeze({
  minUs: 2_000_000n,
  /** The music goes on behind the end of the loop: a repetition starts up to a frame later. The import
   * measures this much of it. */
  tailUs: 250_000n,
  /** No repetition starts later than this. The rest of the tail is there for rounding. */
  lateUs: 200_000n,
});
