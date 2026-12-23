import path from "node:path";
import { Worker } from "node:worker_threads";
import { FontRejected, type FontRejectionCode, type FontUploadFormat } from "@editagent/domain";
import type { ValidatedFont } from "./validate.js";

/** Every validation slot and waiting place is taken. The upload is unchanged. */
export class FontValidatorBusy extends Error {
  constructor() {
    super("Font validation is busy. Try again shortly.");
    this.name = "FontValidatorBusy";
  }
}

/**
 * The deadline passed without a verdict. Limits on the font bound the work well below it, so this
 * says that the host is overloaded, not that the font is bad. The upload is unchanged.
 */
export class FontValidatorTimeout extends Error {
  constructor() {
    super("Font validation did not finish in time. Try again shortly.");
    this.name = "FontValidatorTimeout";
  }
}

export interface FontValidatorLimits {
  readonly timeoutMs: number;
  readonly concurrency: number;
  readonly waiting: number;
  /** One account runs one validation at a time and can queue this many more. */
  readonly waitingPerAccount: number;
}

const DEFAULTS: FontValidatorLimits = {
  timeoutMs: 10_000,
  concurrency: 2,
  waiting: 8,
  waitingPerAccount: 2,
};

type Verdict = { font: ValidatedFont } | { rejected: FontRejectionCode };

/**
 * Validates each font in a fresh thread with a bounded heap and a deadline. The thread gets no
 * environment, and its termination stops JavaScript and WebAssembly loops alike.
 */
export class FontValidator {
  private readonly limits: FontValidatorLimits;
  /** The account of each running validation. */
  private readonly running = new Set<string>();
  private readonly queue: { readonly account: string; readonly start: () => void }[] = [];

  constructor(
    limits: Partial<FontValidatorLimits> = {},
    private readonly thread = path.join(__dirname, "validator-thread.js"),
  ) {
    this.limits = { ...DEFAULTS, ...limits };
  }

  async validate(
    bytes: Uint8Array,
    format: FontUploadFormat,
    account: string,
  ): Promise<ValidatedFont> {
    await this.enter(account);
    try {
      return await this.run(bytes, format);
    } finally {
      this.leave(account);
    }
  }

  private async enter(account: string): Promise<void> {
    if (this.running.size < this.limits.concurrency && !this.running.has(account)) {
      this.running.add(account);
      return;
    }
    const own = this.queue.filter((waiting) => waiting.account === account).length;
    if (this.queue.length >= this.limits.waiting || own >= this.limits.waitingPerAccount)
      throw new FontValidatorBusy();
    await new Promise<void>((start) => this.queue.push({ account, start }));
  }

  /** Hands the slot to the first waiting account that has no validation running. */
  private leave(account: string): void {
    this.running.delete(account);
    const next = this.queue.findIndex((waiting) => !this.running.has(waiting.account));
    if (next === -1) return;
    const [waiting] = this.queue.splice(next, 1);
    this.running.add(waiting!.account);
    waiting!.start();
  }

  private async run(bytes: Uint8Array, format: FontUploadFormat): Promise<ValidatedFont> {
    const worker = new Worker(this.thread, {
      workerData: { bytes, format },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const verdict = await new Promise<Verdict>((resolve, reject) => {
        const exhausted = () => reject(new FontRejected("resource_limit_exceeded"));
        timer = setTimeout(() => reject(new FontValidatorTimeout()), this.limits.timeoutMs);
        worker.once("message", resolve);
        worker.once("error", (error: Error & { code?: string }) =>
          error.code === "ERR_WORKER_OUT_OF_MEMORY" ? exhausted() : reject(error),
        );
        worker.once("exit", exhausted);
      });
      if ("rejected" in verdict) throw new FontRejected(verdict.rejected);
      return verdict.font;
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  }
}
