import { useSyncExternalStore } from "react";

export interface PreviewClock {
  get(): bigint;
  seek(value: bigint): void;
  publish(value: bigint): void;
  /**
   * Moves the playhead only. Written times stay until `settle`: drawing text for every frame costs
   * a browser without a graphics processor frames of the picture that plays.
   */
  glide(value: bigint): void;
  settle(): void;
  subscribe(listener: () => void): () => void;
  /** Also called for `glide`. */
  onMove(listener: () => void): () => void;
  onSeek(listener: (value: bigint) => void): () => void;
}

export function createPreviewClock(initial = 0n): PreviewClock {
  let current = initial;
  const changes = new Set<() => void>();
  const moves = new Set<() => void>();
  const seeks = new Set<(value: bigint) => void>();
  /** The value that the listeners of `changes` know. */
  let written = initial;
  function glide(value: bigint) {
    if (value === current) return;
    current = value;
    moves.forEach((listener) => listener());
  }
  function settle() {
    if (written === current) return;
    written = current;
    changes.forEach((listener) => listener());
  }
  function publish(value: bigint) {
    glide(value);
    settle();
  }
  return {
    get: () => current,
    publish,
    glide,
    settle,
    seek(value) {
      publish(value);
      seeks.forEach((listener) => listener(value));
    },
    subscribe(listener) {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onMove(listener) {
      moves.add(listener);
      return () => moves.delete(listener);
    },
    onSeek(listener) {
      seeks.add(listener);
      return () => seeks.delete(listener);
    },
  };
}

export function usePreviewTime(clock: PreviewClock) {
  return useSyncExternalStore(clock.subscribe, clock.get, clock.get);
}
