/** The B-roll of a timeline (US-413): one overlay track that never covers the hook. Pure data. */
import { DomainError } from "../../kernel/error.js";
import { uuidV7 } from "../../kernel/id.js";
import { microseconds } from "../../kernel/time.js";
import { object, text } from "./validation.js";

export const BROLL_LIMITS = Object.freeze({
  /** The hook that no B-roll covers. A timeline can protect more, and never less. */
  hookUs: 3_000_000n,
  minClipUs: 2_000_000n,
  maxClipUs: 4_000_000n,
  /** Each one is a file that the render has to stage, and a source that a later run has to read. */
  maxClips: 8,
  /** A cut that leaves less than this of a clip removes the clip: it would only flash up. */
  minKeptUs: 1_000_000n,
  /** Lowest level of a clip. The file of a clip can have sound, and nobody asked to hear it. */
  volumeDb: -60,
});
export interface BrollV1 {
  schemaVersion: "1.0.0";
  /** The overlay track that holds all of it. */
  trackId: string;
  /** No clip of the track starts before this time of the composition. */
  hookEndUs: string;
}
export function restoreBroll(value: unknown): BrollV1 {
  const d = object(value, ["schemaVersion", "trackId", "hookEndUs"]),
    hookEndUs = microseconds(d.hookEndUs as string);
  if (d.schemaVersion !== "1.0.0") throw new DomainError("Unsupported B-roll schema version.");
  if (hookEndUs < BROLL_LIMITS.hookUs)
    throw new DomainError("B-roll has to leave at least the first three seconds free.");
  return {
    schemaVersion: "1.0.0",
    trackId: uuidV7(text(d.trackId)),
    hookEndUs: String(hookEndUs),
  };
}
