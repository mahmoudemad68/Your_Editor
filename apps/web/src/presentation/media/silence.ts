import { useEffect, useRef, useState } from "react";

/** How long an active Job may stay silent before its durable state is read again. */
export const JOB_SILENCE_MS = 5_000;
/** Longest wait between reads while a Job is still active and nothing changes. */
export const MAX_JOB_SILENCE_MS = 30_000;
const READ_TIMEOUT_MS = 15_000;

/** Bounds one read, so a response that never arrives cannot end the silence fallback. */
export const readSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);

/**
 * Job events are best effort, and a lost terminal event has no successor to reveal the gap.
 * This holds one timer: each restart replaces the previous wait, news restores the shortest
 * wait, and every read without news doubles it up to the maximum. Only silence on an open
 * stream counts: while it is paused nothing is read, because the reconnect reads once itself.
 */
export class SilenceTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private delay = JOB_SILENCE_MS;
  private stopped = false;

  constructor(
    private readonly read: () => void,
    private paused = false,
  ) {}

  restart(news: boolean) {
    clearTimeout(this.timer);
    if (this.stopped || this.paused) return;
    if (news) this.delay = JOB_SILENCE_MS;
    this.timer = setTimeout(() => {
      this.delay = Math.min(this.delay * 2, MAX_JOB_SILENCE_MS);
      this.read();
    }, this.delay);
  }

  /** The stream is closed. */
  pause() {
    this.paused = true;
    clearTimeout(this.timer);
  }

  /** The stream is open. Starts the shortest wait. */
  resume() {
    this.paused = false;
    this.restart(true);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}

/**
 * Reads durable media rows again while `active`, the stream is open and no Job event has
 * reported news. `read` must not reject. Report the stream through the returned callbacks: a
 * new subscriber hears nothing about a stream that is already open, so call `opened` before
 * subscribing as well.
 */
export function useSilenceFallback(active: boolean, read: () => Promise<void>) {
  const current = useRef<SilenceTimer | null>(null);
  const open = useRef(true);
  useEffect(() => {
    if (!active) return;
    const timer = new SilenceTimer(
      () => void read().then(() => timer.restart(false)),
      !open.current,
    );
    current.current = timer;
    timer.restart(true);
    return () => {
      timer.stop();
      current.current = null;
    };
  }, [active, read]);
  const [callbacks] = useState(() => ({
    news: () => current.current?.restart(true),
    opened: () => {
      open.current = true;
      current.current?.resume();
    },
    interrupted: () => {
      open.current = false;
      current.current?.pause();
    },
  }));
  return callbacks;
}

/**
 * Remembers that a durable row read is owed, for a change the cached rows do not show yet.
 * `begin` marks the start of a read, and the callback it returns reports that the read got its
 * answer. A read that began before the latest change does not cover it, and a read that fails
 * reports nothing, so in both cases the read stays owed.
 */
export function useOwedRead() {
  const [owed, setOwed] = useState(false);
  const changes = useRef(0);
  const [marks] = useState(() => ({
    owe: () => {
      changes.current += 1;
      setOwed(true);
    },
    begin: () => {
      const covered = changes.current;
      return () => {
        if (covered === changes.current) setOwed(false);
      };
    },
  }));
  return [owed, marks] as const;
}
