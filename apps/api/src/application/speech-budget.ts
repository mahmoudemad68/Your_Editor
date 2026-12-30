import type { UserId } from "@editagent/domain";
import { type Clock } from "./clock.js";
import { LoginRateLimit } from "./login-rate-limit.js";

/**
 * What the speech route may hold and read. One answer is in memory until its caller has it, at most
 * 9.6 MB, so `shared` also bounds that memory. A player asks for one cut at a time; the others in
 * `active` are requests that it has just given up.
 */
export const SPEECH_LIMITS = { perMinute: 60, active: 3, shared: 8 } as const;
/** An answer takes far less than a second, so a place is soon free again. */
const BUSY_RETRY_SECONDS = 1;

/** A 429. Nothing was looked up in the storage or read from it. */
export class SpeechLimited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Too many speech requests. Try again shortly.");
    this.name = "SpeechLimited";
  }
}

/** Counts in this process only, like the limits of sign-in and font validation. */
export class SpeechBudget {
  private readonly requests = new LoginRateLimit(SPEECH_LIMITS.perMinute, 60_000);
  private readonly active = new Map<UserId, number>();
  private total = 0;

  constructor(private readonly clock: Clock) {}

  /** Takes a place until the returned function is called. Calling it again does nothing. */
  enter(actor: UserId): () => void {
    const mine = this.active.get(actor) ?? 0;
    // First, so that a request that finds no place does not use up the minute.
    if (mine >= SPEECH_LIMITS.active || this.total >= SPEECH_LIMITS.shared)
      throw new SpeechLimited(BUSY_RETRY_SECONDS);
    const now = Number(this.clock.now());
    if (!this.requests.allow(actor, now))
      throw new SpeechLimited(Math.ceil(this.requests.retryAfterMs(actor, now) / 1000));
    this.active.set(actor, mine + 1);
    this.total += 1;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      this.total -= 1;
      const others = this.active.get(actor)! - 1;
      if (others === 0) this.active.delete(actor);
      else this.active.set(actor, others);
    };
  }
}
