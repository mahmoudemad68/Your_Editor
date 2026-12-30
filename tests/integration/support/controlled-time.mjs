/** The wait of the API for the trace of an agent render (LOOKUP_DEADLINE_MS). */
export const LOOKUP_DEADLINE_MS = 200;

/**
 * Stops the clock that this wait reads, and holds back its timer, until the test moves time.
 * Every other timer stays real, so HTTP and the consumers of a test go on as usual.
 */
export function controlledTime(t) {
  const { setTimeout: start, clearTimeout: clear, performance } = globalThis;
  const timers = new Set();
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
    // A consumer of the test may use the same delay, and the lookup starts timers of its own.
    const held = delay === LOOKUP_DEADLINE_MS && new Error().stack.includes("request-telemetry");
    if (!held) return start(callback, delay, ...args);
    const timer = { callback, due: now + delay };
    timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", (timer) => {
    if (!timers.delete(timer)) clear(timer);
  });
  return {
    /** Timers that are neither due nor cleared. */
    pending: () => timers.size,
    /** Moves the clock only, as when the event loop is blocked and no timer can fire. */
    block(ms) {
      now += ms;
    },
    advance(ms) {
      now += ms;
      for (const timer of timers)
        if (timer.due <= now) {
          timers.delete(timer);
          timer.callback();
        }
    },
  };
}

/** A promise that the test settles. */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
