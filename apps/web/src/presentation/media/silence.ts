import { useCallback, useEffect, useRef } from "react";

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
 * wait, and every read without news doubles it up to the maximum.
 */
export class SilenceTimer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private delay = JOB_SILENCE_MS;
  private stopped = false;

  constructor(private readonly read: () => void) {}

  restart(news: boolean) {
    clearTimeout(this.timer);
    if (this.stopped) return;
    if (news) this.delay = JOB_SILENCE_MS;
    this.timer = setTimeout(() => {
      this.delay = Math.min(this.delay * 2, MAX_JOB_SILENCE_MS);
      this.read();
    }, this.delay);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}

/**
 * Reads durable media rows again while `active` and no Job event has reported news.
 * Returns the callback that reports news. `read` must not reject.
 */
export function useSilenceFallback(active: boolean, read: () => Promise<void>) {
  const current = useRef<SilenceTimer | null>(null);
  useEffect(() => {
    if (!active) return;
    const timer = new SilenceTimer(() => void read().then(() => timer.restart(false)));
    current.current = timer;
    timer.restart(true);
    return () => {
      timer.stop();
      current.current = null;
    };
  }, [active, read]);
  return useCallback(() => current.current?.restart(true), []);
}
