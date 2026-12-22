import { createPreviewClock, type PreviewClock } from "../editor/preview-clock";

/**
 * Shared time of one player, in integer microseconds (ADR-008). Panels create or receive the
 * clock, call `seek`, and follow it with `subscribe` (or `usePreviewTime` in React). The value is
 * always the start of the shown frame once a player is ready; seeks made before then are kept
 * and applied when the video loads.
 */
export interface PlayerClock extends PreviewClock {
  /**
   * Used by the player only: turns a requested time into the frame start it will show, before any
   * subscriber sees it. Returns a function that removes the resolver.
   */
  resolveWith(resolve: (us: bigint) => bigint): () => void;
}

export function createPlayerClock(initial = 0n): PlayerClock {
  const clock = createPreviewClock(initial);
  const unresolved = (us: bigint) => (us < 0n ? 0n : us);
  let resolver = unresolved;
  return {
    ...clock,
    seek: (us) => clock.seek(resolver(us)),
    resolveWith(resolve) {
      resolver = resolve;
      return () => {
        if (resolver === resolve) resolver = unresolved;
      };
    },
  };
}
