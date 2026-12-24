import path from "node:path";
import { Worker } from "node:worker_threads";
import { FontRejected, type FontRejectionCode, type FontUploadFormat } from "@editagent/domain";
import { harfBuzz } from "./reserialize.js";
import type { ValidatedFont } from "./validate.js";

/** No waiting place is free, or none was reached in time. The upload is unchanged. */
export class FontValidatorBusy extends Error {
  readonly retryAfterMs = 5_000;
  constructor() {
    super("Font validation is busy. Try again shortly.");
    this.name = "FontValidatorBusy";
  }
}

/**
 * The deadline passed without a verdict, now or in the last minute for the same font. A loaded
 * host can cause this too, so it never says that the font is bad. The upload is unchanged.
 */
export class FontValidatorTimeout extends Error {
  constructor(readonly retryAfterMs: number) {
    super("Font validation did not finish in time. Try again later.");
    this.name = "FontValidatorTimeout";
  }
}

/** A stored font. Only this reference waits; the bytes are read when a slot is free. */
export interface FontSource {
  /** The caller checks that `read` returns the bytes with this digest. */
  readonly sha256: string;
  read(): Promise<Uint8Array>;
}

export interface FontValidatorLimits {
  /** The thread is terminated after this time and its slot is free again. */
  readonly timeoutMs: number;
  /** Validations at once, and so also reads at once. One account has at most one of them. */
  readonly concurrency: number;
  /** Accounts that can run or wait at once. Each has room for a first request. */
  readonly accounts: number;
  /**
   * Requests that one account can have waiting. They take no other account's place and hold no
   * bytes. Five fit an upload every two seconds while each one takes up to ten.
   */
  readonly waitingPerAccount: number;
  readonly maxWaitMs: number;
  /** After a deadline, how long the same account cannot start the same font again. */
  readonly cooldownMs: number;
}

const DEFAULTS: FontValidatorLimits = {
  timeoutMs: 10_000,
  concurrency: 2,
  accounts: 32,
  waitingPerAccount: 5,
  maxWaitMs: 30_000,
  cooldownMs: 60_000,
};
const MAX_COOLDOWNS = 256;
/** Slot time counts half after this time. */
const USE_HALF_LIFE_MS = 30_000;
/** Slot time that no longer changes any order. */
const FORGOTTEN_MS = 1;

type Verdict = { font: ValidatedFont } | { rejected: FontRejectionCode };

/**
 * Validates each font in a fresh thread with a bounded heap and a deadline. The thread gets no
 * environment, and its termination stops JavaScript and WebAssembly loops alike. Accounts take
 * turns: the next slot goes to the waiting account that used the least slot time lately, whatever
 * number of requests it has waiting. With fonts of equal cost that is a round robin. Counting time
 * and not requests keeps slow fonts from crowding out quick ones. All state is in this process.
 */
export class FontValidator {
  private readonly limits: FontValidatorLimits;
  /** The account of each running validation. */
  private readonly running = new Set<string>();
  /** Slot time that each account used lately, as of `at`. */
  private readonly used = new Map<string, { readonly ms: number; readonly at: number }>();
  /** Waiting requests of each account, in order of arrival. */
  private readonly waiting = new Map<string, (() => void)[]>();
  /** When a font that ran out of time can start again, by account and digest. */
  private readonly cooldowns = new Map<string, number>();
  /** Only overlapping requests with verified bytes can share the current validator's work. */
  private readonly inFlight = new Map<string, Promise<ValidatedFont>>();

  constructor(
    limits: Partial<FontValidatorLimits> = {},
    private readonly thread = path.join(__dirname, "validator-thread.js"),
    private readonly now = () => performance.now(),
  ) {
    this.limits = { ...DEFAULTS, ...limits };
  }

  async validate(
    source: FontSource,
    format: FontUploadFormat,
    account: string,
  ): Promise<ValidatedFont> {
    const key = `${account} ${source.sha256}`;
    this.checkCooldown(key);
    await this.enter(account);
    const start = this.now();
    try {
      // The same font can have run out of time while this request waited.
      this.checkCooldown(key);
      const bytes = await source.read();
      return await this.inspect(bytes, format, source.sha256).catch((error: unknown) => {
        if (error instanceof FontValidatorTimeout) this.startCooldown(key);
        throw error;
      });
    } finally {
      this.charge(account, start);
      this.leave(account);
    }
  }

  private recentUse(account: string, now: number): number {
    const use = this.used.get(account);
    return use === undefined ? 0 : use.ms * 2 ** ((use.at - now) / USE_HALF_LIFE_MS);
  }

  /** Entries fade within minutes, and each one cost a validation, so few can exist at once. */
  private charge(account: string, start: number): void {
    const now = this.now();
    this.used.set(account, { ms: this.recentUse(account, now) + now - start, at: now });
    for (const known of this.used.keys())
      if (this.recentUse(known, now) < FORGOTTEN_MS) this.used.delete(known);
  }

  private checkCooldown(key: string): void {
    const until = this.cooldowns.get(key);
    if (until === undefined) return;
    const left = until - this.now();
    if (left > 0) throw new FontValidatorTimeout(left);
    this.cooldowns.delete(key);
  }

  /** Each entry cost a full deadline, so few can exist at once. Old ones are dropped here. */
  private startCooldown(key: string): void {
    const now = this.now();
    for (const [old, until] of this.cooldowns) if (until <= now) this.cooldowns.delete(old);
    if (this.cooldowns.size >= MAX_COOLDOWNS)
      this.cooldowns.delete(this.cooldowns.keys().next().value!);
    this.cooldowns.set(key, now + this.limits.cooldownMs);
  }

  private async enter(account: string): Promise<void> {
    if (this.running.size < this.limits.concurrency && !this.running.has(account)) {
      this.running.add(account);
      return;
    }
    const own = this.waiting.get(account) ?? [];
    const accounts = new Set([...this.running, ...this.waiting.keys()]);
    if (
      own.length >= this.limits.waitingPerAccount ||
      (!accounts.has(account) && accounts.size >= this.limits.accounts)
    )
      throw new FontValidatorBusy();
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        own.splice(own.indexOf(start), 1);
        if (own.length === 0) this.waiting.delete(account);
        reject(new FontValidatorBusy());
      }, this.limits.maxWaitMs);
      own.push(start);
      this.waiting.set(account, own);
    });
  }

  /** Hands the slot to the next account in turn that has no validation running. */
  private leave(account: string): void {
    this.running.delete(account);
    const now = this.now();
    let next: string | undefined;
    for (const candidate of this.waiting.keys()) {
      if (this.running.has(candidate)) continue;
      // Between equals, the one that waits longer.
      if (next === undefined || this.recentUse(candidate, now) < this.recentUse(next, now))
        next = candidate;
    }
    if (next === undefined) return;
    const own = this.waiting.get(next)!;
    const start = own.shift()!;
    // A later request of this account goes behind the accounts that wait now.
    this.waiting.delete(next);
    if (own.length > 0) this.waiting.set(next, own);
    this.running.add(next);
    start();
  }

  private async inspect(
    bytes: Uint8Array,
    format: FontUploadFormat,
    verifiedDigest: string,
  ): Promise<ValidatedFont> {
    // A validator instance runs exactly one version. The declared format remains part of
    // the key because the same bytes can pass one declaration and fail another.
    const key = `${format} ${verifiedDigest}`;
    const active = this.inFlight.get(key);
    if (active !== undefined) return active;
    const validation = this.run(bytes, format);
    this.inFlight.set(key, validation);
    try {
      return await validation;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async run(bytes: Uint8Array, format: FontUploadFormat): Promise<ValidatedFont> {
    const code = await harfBuzz();
    const worker = new Worker(this.thread, {
      workerData: { bytes, format, code },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const verdict = await new Promise<Verdict>((resolve, reject) => {
        const exhausted = () => reject(new FontRejected("resource_limit_exceeded"));
        timer = setTimeout(
          () => reject(new FontValidatorTimeout(this.limits.cooldownMs)),
          this.limits.timeoutMs,
        );
        worker.once("message", resolve);
        worker.once("error", (error: Error & { code?: string }) =>
          error.code === "ERR_WORKER_OUT_OF_MEMORY" ? exhausted() : reject(error),
        );
        worker.once("exit", (code) =>
          reject(new Error(`Font validation worker exited without a verdict (${code}).`)),
        );
      });
      if ("rejected" in verdict) throw new FontRejected(verdict.rejected);
      return verdict.font;
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  }
}
