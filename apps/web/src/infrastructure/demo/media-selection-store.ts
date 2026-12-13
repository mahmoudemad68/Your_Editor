import { DEMO_STORAGE_PREFIX } from "../../contracts/workspace-mode";
import type { DemoStorage } from "./runtime";

export interface MediaSelection {
  added: boolean;
  removed: string[];
}

export const EMPTY_MEDIA_SELECTION: MediaSelection = { added: false, removed: [] };

const DATABASE = `${DEMO_STORAGE_PREFIX}media-selection`;
const STORE = "selections";
const RESET = "legacy-reset";

function isSelection(value: unknown): value is MediaSelection {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<MediaSelection>;
  return (
    typeof record.added === "boolean" &&
    Array.isArray(record.removed) &&
    record.removed.every((id: unknown) => typeof id === "string")
  );
}

function legacySelection(storage: DemoStorage | null, key: string): MediaSelection {
  const raw = storage?.getItem(key);
  if (raw == null) return EMPTY_MEDIA_SELECTION;
  try {
    const value: unknown = JSON.parse(raw);
    if (isSelection(value)) return value;
  } catch {
    // Leave malformed legacy bytes intact. A committed selection retires the legacy key.
  }
  return EMPTY_MEDIA_SELECTION;
}

class MediaDatabaseBlockedError extends Error {}

function openDatabase(
  factory: IDBFactory | null | undefined,
  blockedSettled: () => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const indexedDB = factory === undefined ? globalThis.indexedDB : factory;
    if (!indexedDB) throw new Error("IndexedDB is unavailable.");
    const request = indexedDB.open(DATABASE, 1);
    let abandoned = false;
    const timeout = setTimeout(() => abandon(), 10_000);
    function abandon() {
      clearTimeout(timeout);
      abandoned = true;
      reject(new MediaDatabaseBlockedError("The demo media database could not be opened."));
    }
    // A request queued behind an earlier blocked open may never get its own blocked event.
    request.onblocked = abandon;
    request.onupgradeneeded = () => {
      if (abandoned) request.transaction?.abort();
      else request.result.createObjectStore(STORE);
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
  work: (store: IDBObjectStore, withinTransaction: (callback: () => void) => void) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const tx = db.transaction(STORE, "readwrite");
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
      result = work(tx.objectStore(STORE), withinTransaction);
    });
  });
}

export function createMediaSelectionStore(
  key: string,
  legacy: DemoStorage | null,
  lifetime: AbortSignal,
  factory?: IDBFactory | null,
) {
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
        if (!(error instanceof MediaDatabaseBlockedError)) connection = undefined;
        throw error;
      });
    return connection;
  }

  async function update<T>(
    signal: AbortSignal,
    decide: (latest: MediaSelection) => { value: T; next?: MediaSelection },
  ) {
    return transact(await database(), signal, (store, tryRequest) => {
      const result = { value: undefined as T, selection: EMPTY_MEDIA_SELECTION, changed: false };
      const get = store.get(key);
      const apply = (latest: MediaSelection, migrating: boolean) => {
        const { value, next } = decide(latest);
        result.value = value;
        result.selection = next ?? latest;
        result.changed = next !== undefined;
        if (migrating || next) store.put(result.selection, key);
      };
      get.onsuccess = () =>
        tryRequest(() => {
          const saved: unknown = get.result;
          if (saved !== undefined) {
            if (!isSelection(saved)) throw new Error("Invalid saved demo media selection.");
            apply(saved, false);
          } else {
            const reset = store.get(RESET);
            reset.onsuccess = () =>
              tryRequest(() =>
                apply(reset.result ? EMPTY_MEDIA_SELECTION : legacySelection(legacy, key), true),
              );
          }
        });
      return result;
    });
  }

  async function reset(signal: AbortSignal) {
    await transact(await database(), signal, (store) => {
      store.clear();
      // This also retires legacy selections that no tab has opened yet.
      store.put(true, RESET);
    });
  }

  return { update, reset };
}
