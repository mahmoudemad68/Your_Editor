import { DEMO_STORAGE_PREFIX } from "../../contracts/workspace-mode";
import type { DemoId } from "../../contracts/identifiers";

/** Scripted result for one demo operation. */
export type DemoOutcomeScript =
  "success" | "failure" | "conflict" | "forbidden" | "not-found" | "unavailable";

/** Per-operation scripts. Operations without an entry succeed. */
export type DemoScript = Readonly<Record<string, DemoOutcomeScript>>;

/** Minimal Storage surface so tests and browsers without storage work the same way. */
export interface DemoStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DemoRuntimeOptions {
  readonly scenarioId: string;
  readonly fixtureVersion: string;
  readonly script?: DemoScript;
  /** Simulated latency for each step. Defaults to 250 ms. */
  readonly stepMs?: number;
  /** Browser storage for demo drafts. Omit to keep demo state in memory only. */
  readonly storage?: DemoStorage | null;
}

/**
 * Deterministic, disposable runtime shared by every demo adapter of one workspace.
 * - All timers are tracked and cleared on dispose; no work outlives the workspace.
 * - Identifiers are `demo_<kind>_<n>` with a per-workspace counter: same script, same IDs.
 * - Persisted keys always start with `editagent-demo:<scenario>:<fixtureVersion>:`.
 */
export class DemoRuntime {
  readonly scenarioId: string;
  readonly fixtureVersion: string;
  readonly stepMs: number;
  private readonly script: DemoScript;
  private readonly storage: DemoStorage | null;
  private readonly timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  private readonly counters = new Map<string, number>();
  private readonly disposers = new Set<() => void>();
  private disposedFlag = false;

  constructor(options: DemoRuntimeOptions) {
    this.scenarioId = options.scenarioId;
    this.fixtureVersion = options.fixtureVersion;
    this.script = options.script ?? {};
    this.stepMs = options.stepMs ?? 250;
    this.storage = options.storage ?? null;
  }

  get disposed(): boolean {
    return this.disposedFlag;
  }

  /** Number of simulated timers still pending. Zero after dispose. */
  get pendingTimers(): number {
    return this.timers.size;
  }

  outcome(operation: string): DemoOutcomeScript {
    return this.script[operation] ?? "success";
  }

  nextId(kind: string): DemoId {
    const count = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, count);
    return `demo_${kind}_${count}`;
  }

  /**
   * Waits `steps` simulated steps. Resolves `false` when the signal aborts or the runtime is
   * disposed first; the timer is always cleared.
   */
  wait(signal?: AbortSignal, steps = 1): Promise<boolean> {
    if (this.disposedFlag || signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const finish = (elapsed: boolean) => {
        clearTimeout(handle);
        this.timers.delete(handle);
        signal?.removeEventListener("abort", onAbort);
        resolve(elapsed);
      };
      const onAbort = () => finish(false);
      const handle = setTimeout(() => finish(true), this.stepMs * steps);
      this.timers.set(handle, onAbort);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Schedules a background step (job progress). Cleared on dispose. */
  schedule(callback: () => void, steps = 1): () => void {
    if (this.disposedFlag) return () => undefined;
    const cancel = () => {
      clearTimeout(handle);
      this.timers.delete(handle);
    };
    const handle = setTimeout(() => {
      this.timers.delete(handle);
      if (!this.disposedFlag) callback();
    }, this.stepMs * steps);
    this.timers.set(handle, cancel);
    return cancel;
  }

  onDispose(callback: () => void): void {
    this.disposers.add(callback);
  }

  storageKey(name: string): string {
    return `${DEMO_STORAGE_PREFIX}${this.scenarioId}:${this.fixtureVersion}:${name}`;
  }

  readState<T>(name: string, guard: (value: unknown) => value is T): T | null {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(this.storageKey(name));
      if (raw === null) return null;
      const value: unknown = JSON.parse(raw);
      return guard(value) ? value : null;
    } catch {
      return null;
    }
  }

  writeState(name: string, value: unknown): void {
    if (!this.storage || this.disposedFlag) return;
    try {
      this.storage.setItem(this.storageKey(name), JSON.stringify(value));
    } catch {
      // Storage may be full or blocked; demo state then stays in memory only.
    }
  }

  /** Reset restores the sample state only: it removes this scenario's demo keys. */
  clearState(names: readonly string[]): void {
    if (!this.storage) return;
    for (const name of names) {
      try {
        this.storage.removeItem(this.storageKey(name));
      } catch {
        // Ignore blocked storage.
      }
    }
  }

  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    for (const [handle, abort] of [...this.timers]) {
      clearTimeout(handle);
      this.timers.delete(handle);
      abort();
    }
    for (const callback of this.disposers) callback();
    this.disposers.clear();
  }
}
