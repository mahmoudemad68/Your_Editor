/** Bounded retry for a pinned image build whose source download can arrive corrupted. */
import { setTimeout as delay } from "node:timers/promises";

/**
 * Only a build that ran and exited non-zero is retried. A missing Docker binary
 * or an exhausted build timeout has no exit status and fails at once.
 */
export async function retryImageBuild(
  build,
  { attempts = 3, backoffMs = 5000, log = console.error } = {},
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await build();
    } catch (error) {
      if (attempt >= attempts || typeof error?.status !== "number") throw error;
      // The counter only: the error text and build output never enter this line.
      log(`MinIO test image build: attempt ${attempt} of ${attempts} failed, retrying`);
      await delay(attempt * backoffMs);
    }
  }
}
