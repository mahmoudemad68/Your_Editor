/** Keeps signed preview and inspection reads bounded, including during page and filter changes. */
export class MediaRequestQueue {
  private readonly waiting = new Set<() => void>();
  private active = 0;

  constructor(private readonly limit: number) {}

  run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        this.waiting.delete(start);
        reject(signal.reason);
      };
      const start = () => {
        this.waiting.delete(start);
        signal.removeEventListener("abort", cancel);
        this.active += 1;
        void Promise.resolve()
          .then(() => {
            signal.throwIfAborted();
            return task();
          })
          .then(resolve, reject)
          .finally(() => {
            this.active -= 1;
            this.next();
          });
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.waiting.add(start);
      this.next();
    });
  }

  private next() {
    if (this.active < this.limit) this.waiting.values().next().value?.();
  }
}
