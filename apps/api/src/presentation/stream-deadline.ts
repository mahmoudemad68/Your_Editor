import { ServiceUnavailableException } from "@nestjs/common";

/**
 * How long a stream waits for one authorization. Without a limit, a stalled
 * lookup would keep the stream of a signed-out caller open.
 */
export const SSE_AUTHORIZATION_TIMEOUT_MS = 2000;

/**
 * Rejects when `work` has not settled in time. The work itself is not cancelled,
 * so a late result must not write: callers check that their stream is still open.
 */
export function withinAuthorizationDeadline<T>(work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ServiceUnavailableException("Authorization timed out.")),
      SSE_AUTHORIZATION_TIMEOUT_MS,
    );
    void work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
