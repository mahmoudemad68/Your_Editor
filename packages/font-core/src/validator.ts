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

export interface FontValidatorLimits {
  readonly timeoutMs: number;
  readonly concurrency: number;
  readonly waiting: number;
}

const DEFAULTS: FontValidatorLimits = { timeoutMs: 10_000, concurrency: 2, waiting: 8 };

type Verdict = { font: ValidatedFont } | { rejected: FontRejectionCode };

/**
 * Validates each font in a fresh thread with a bounded heap and a deadline. The thread gets no
 * environment, and its termination stops JavaScript and WebAssembly loops alike.
 */
export class FontValidator {
  private readonly limits: FontValidatorLimits;
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(
    limits: Partial<FontValidatorLimits> = {},
    private readonly thread = path.join(__dirname, "validator-thread.js"),
  ) {
    this.limits = { ...DEFAULTS, ...limits };
  }

  async validate(bytes: Uint8Array, format: FontUploadFormat): Promise<ValidatedFont> {
    if (this.active >= this.limits.concurrency) {
      if (this.queue.length >= this.limits.waiting) throw new FontValidatorBusy();
      // The finishing validation hands its slot over, so `active` does not change here.
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else this.active++;
    try {
      return await this.run(bytes, format);
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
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
        timer = setTimeout(exhausted, this.limits.timeoutMs);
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
