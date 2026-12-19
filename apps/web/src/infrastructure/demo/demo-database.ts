import { DEMO_STORAGE_PREFIX } from "../../contracts/workspace-mode";
import type { DemoRuntime, DemoStorage } from "./runtime";

const DATABASE = `${DEMO_STORAGE_PREFIX}media-selection`;
const ALL_STORES = ["selections", "projects", "run-history", "metadata"];
const MEDIA_RESET = "legacy-reset";
const WORKSPACE_RESET = "workspace-reset";
const PROJECT_SEQUENCE = "project-sequence";
// The old per-tab Number counter could never reach this range.
const FIRST_PROJECT_NUMBER = 10n ** 30n;

type Store = "selections" | "projects" | "run-history";
type State<T> = {
  store: Store;
  name: string;
  fallback: T;
  accepts: (value: unknown) => value is T;
  migrate?: (legacy: T, nextProjectId: () => string) => T;
};

function readLegacy<T>(
  storage: DemoStorage | null,
  key: string,
  state: State<T>,
  nextProjectId: () => string,
): T {
  const raw = storage?.getItem(key);
  if (raw == null) return state.fallback;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Preserve malformed legacy bytes and use the fixture.
    return state.fallback;
  }
  return state.accepts(value) ? (state.migrate?.(value, nextProjectId) ?? value) : state.fallback;
}

class DemoDatabaseBlockedError extends Error {}

function openDatabase(
  factory: IDBFactory | null | undefined,
  blockedSettled: () => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const indexedDB = factory === undefined ? globalThis.indexedDB : factory;
    if (!indexedDB) throw new Error("IndexedDB is unavailable.");
    const request = indexedDB.open(DATABASE, 2);
    let abandoned = false;
    const timeout = setTimeout(() => abandon(), 10_000);
    function abandon() {
      clearTimeout(timeout);
      abandoned = true;
      reject(new DemoDatabaseBlockedError("The demo workspace database could not be opened."));
    }
    // A request queued behind an earlier blocked open may never get its own blocked event.
    request.onblocked = abandon;
    request.onupgradeneeded = ({ oldVersion }) => {
      if (abandoned) {
        request.transaction?.abort();
        return;
      }
      // Keep v1 selections and its media-only legacy-reset record.
      if (oldVersion === 0) request.result.createObjectStore("selections");
      for (const name of ["projects", "run-history", "metadata"]) {
        request.result.createObjectStore(name);
      }
    };
    request.onerror = () => {
      clearTimeout(timeout);
      if (abandoned) blockedSettled();
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(timeout);
      if (abandoned) {
        request.result.close();
        blockedSettled();
      } else resolve(request.result);
    };
  });
}

function transact<T>(
  db: IDBDatabase,
  signal: AbortSignal,
  stores: string[],
  work: (transaction: IDBTransaction, withinTransaction: (callback: () => void) => void) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const tx = db.transaction(stores, "readwrite");
    let result: T;
    let failure: unknown;
    const abort = () => {
      try {
        tx.abort();
      } catch {
        // The transaction has already finished.
      }
    };
    const cleanUp = () => {
      signal.removeEventListener("abort", abort);
      db.removeEventListener("versionchange", abort);
    };
    tx.oncomplete = () => {
      cleanUp();
      resolve(result);
    };
    tx.onabort = () => {
      cleanUp();
      reject(failure ?? tx.error ?? new DOMException("The transaction was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", abort, { once: true });
    db.addEventListener("versionchange", abort, { once: true });
    const withinTransaction = (callback: () => void) => {
      try {
        callback();
      } catch (error) {
        failure = error;
        abort();
      }
    };
    withinTransaction(() => {
      result = work(tx, withinTransaction);
    });
  });
}

export function createDemoDatabase(
  runtime: DemoRuntime,
  legacy: DemoStorage | null,
  factory?: IDBFactory | null,
) {
  const controller = new AbortController();
  const lifetime = controller.signal;
  let connection: Promise<IDBDatabase> | undefined;
  function database() {
    lifetime.throwIfAborted();
    connection ??= openDatabase(factory, () => {
      connection = undefined;
    })
      .then((db) => {
        const close = () => {
          db.close();
          lifetime.removeEventListener("abort", close);
          connection = undefined;
        };
        if (lifetime.aborted) {
          close();
          lifetime.throwIfAborted();
        }
        db.addEventListener("versionchange", close, { once: true });
        db.addEventListener("close", close, { once: true });
        lifetime.addEventListener("abort", close, { once: true });
        return db;
      })
      .catch((error: unknown) => {
        // Native blocked requests cannot be cancelled. Retries must not queue behind one.
        if (!(error instanceof DemoDatabaseBlockedError)) connection = undefined;
        throw error;
      });
    return connection;
  }

  const listeners = new Map<string, Set<() => void>>();
  function notify(key: string | null) {
    for (const [name, callbacks] of listeners) {
      if (key !== null && name !== key) continue;
      for (const callback of callbacks) {
        try {
          callback();
        } catch {
          // Subscribers cannot change the outcome of committed work.
        }
      }
    }
  }

  let channel: BroadcastChannel | undefined;
  if (typeof window !== "undefined" && factory === undefined) {
    try {
      channel = new window.BroadcastChannel(DATABASE);
      channel.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data === null || typeof data === "string") notify(data);
      };
    } catch {
      // Resume still re-reads committed state if BroadcastChannel is unavailable.
    }
    window.addEventListener("focus", () => notify(null), { signal: lifetime });
    window.document.addEventListener(
      "visibilitychange",
      () => {
        if (window.document.visibilityState === "visible") notify(null);
      },
      { signal: lifetime },
    );
  }
  runtime.onDispose(() => {
    controller.abort();
    channel?.close();
    listeners.clear();
  });

  function publish(key: string | null) {
    try {
      channel?.postMessage(key);
    } catch {
      // A delivered notification only prompts another tab to read IndexedDB.
    }
    notify(key);
  }

  function subscribe(name: string, callback: () => void) {
    const key = runtime.storageKey(name);
    const callbacks = listeners.get(key) ?? new Set();
    callbacks.add(callback);
    listeners.set(key, callbacks);
    return () => {
      callbacks.delete(callback);
      if (!callbacks.size) listeners.delete(key);
    };
  }

  async function update<T, R>(
    state: State<T>,
    decide: (latest: T, nextProjectId: () => string) => { value: R; next?: T },
    signal?: AbortSignal,
  ) {
    const key = runtime.storageKey(state.name);
    const media = state.store === "selections";
    const stores = media ? [state.store] : [state.store, "metadata"];
    const request = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
    const result = await transact(await database(), request, stores, (tx, tryRequest) => {
      const store = tx.objectStore(state.store);
      const metadata = media ? store : tx.objectStore("metadata");
      const result = { value: undefined as R, state: state.fallback, changed: false };
      function start(number: bigint) {
        let sequence = number;
        const nextProjectId = () => {
          if (state.store !== "projects") throw new Error("Project ID requested in another store.");
          return `demo_project_${sequence++}`;
        };
        const apply = (latest: T, migrating = false) => {
          const { value, next } = decide(latest, nextProjectId);
          result.value = value;
          result.state = next ?? latest;
          result.changed = next !== undefined;
          if (migrating || result.changed) store.put(result.state, key);
          if (migrating && !media) metadata.put(true, key);
          if (sequence !== number) metadata.put(String(sequence), PROJECT_SEQUENCE);
        };
        const saved = store.get(key);
        saved.onsuccess = () =>
          tryRequest(() => {
            if (saved.result !== undefined) {
              if (!state.accepts(saved.result)) throw new Error("Invalid saved demo state.");
              apply(saved.result);
              return;
            }
            const reset = metadata.get(media ? MEDIA_RESET : WORKSPACE_RESET);
            reset.onsuccess = () =>
              tryRequest(() => {
                if (reset.result) {
                  apply(state.fallback);
                } else if (media) {
                  apply(readLegacy(legacy, key, state, nextProjectId), true);
                } else {
                  const imported = metadata.get(key);
                  imported.onsuccess = () =>
                    tryRequest(() => {
                      if (imported.result) apply(state.fallback);
                      else apply(readLegacy(legacy, key, state, nextProjectId), true);
                    });
                }
              });
          });
      }
      if (state.store === "projects") {
        const sequence = metadata.get(PROJECT_SEQUENCE);
        sequence.onsuccess = () =>
          tryRequest(() => start(BigInt(sequence.result ?? FIRST_PROJECT_NUMBER)));
      } else {
        start(FIRST_PROJECT_NUMBER);
      }
      return result;
    });
    if (result.changed) publish(key);
    return result;
  }

  async function reset() {
    await transact(await database(), lifetime, ALL_STORES, (tx) => {
      for (const name of ["selections", "projects", "run-history"]) tx.objectStore(name).clear();
      // Keep the sequence so an old link cannot open a project created after a reset.
      tx.objectStore("selections").put(true, MEDIA_RESET);
      tx.objectStore("metadata").put(true, WORKSPACE_RESET);
    });
    publish(null);
  }

  return { update, reset, subscribe };
}

export type DemoDatabase = ReturnType<typeof createDemoDatabase>;
