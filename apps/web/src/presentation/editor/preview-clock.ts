import { useSyncExternalStore } from "react";

export interface PreviewClock {
  get(): bigint;
  seek(value: bigint): void;
  publish(value: bigint): void;
  subscribe(listener: () => void): () => void;
  onSeek(listener: (value: bigint) => void): () => void;
}

export function createPreviewClock(initial = 0n): PreviewClock {
  let current = initial;
  const changes = new Set<() => void>();
  const seeks = new Set<(value: bigint) => void>();
  function publish(value: bigint) {
    if (value === current) return;
    current = value;
    changes.forEach((listener) => listener());
  }
  return {
    get: () => current,
    publish,
    seek(value) {
      publish(value);
      seeks.forEach((listener) => listener(value));
    },
    subscribe(listener) {
      changes.add(listener);
      return () => changes.delete(listener);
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
