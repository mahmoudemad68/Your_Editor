import { DomainError } from "../../kernel/error.js";
import { type UserId } from "../../kernel/id.js";
import { type RefreshSession } from "./refresh-session.js";
import { type User } from "./user.js";

/** Two registrations stored the same email. The HTTP layer maps this to 409. */
export class AccountEmailConflict extends DomainError {
  constructor() {
    super("An account with that email already exists.");
    this.name = "AccountEmailConflict";
  }
}

export type FailedAttemptResult = "recorded" | "locked" | "missing";
export type ClearAttemptsResult = "cleared" | "locked" | "missing";

/**
 * The presented session was active and this call inserted its only replacement.
 * `reused` means the session was already inactive, so every active session for
 * that account was revoked. `rejected` means the token was unknown or the
 * secret did not match; no session was changed.
 *
 * `email` is the account's, read in the same transaction. Once a rotation is
 * stored the presented token is spent, so the caller must be able to answer
 * without asking the store again.
 */
export type RefreshRotation =
  | {
      readonly outcome: "consumed";
      readonly userId: UserId;
      readonly email: string;
      readonly replacement: RefreshSession;
    }
  | { readonly outcome: "reused"; readonly userId: UserId }
  | { readonly outcome: "rejected" };

export type RotationDecision =
  | { readonly action: "reject" }
  | { readonly action: "reuse" }
  | { readonly action: "replace"; readonly replacement: RefreshSession };

/** Persistence port for accounts. Email lookup enforces uniqueness. */
export interface UserRepository {
  findById(id: UserId): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  save(user: User): Promise<void>;
  /**
   * Records one eligible wrong password. The count and lock are a single
   * conditional transition. A locked account is not incremented.
   */
  recordFailedAttempt(
    id: UserId,
    now: bigint,
    limit: number,
    lockForMs: bigint,
  ): Promise<FailedAttemptResult>;
  /**
   * Clears the failure count only while the account is not locked.
   * An active lock is left unchanged.
   */
  clearFailedAttempts(id: UserId, now: bigint): Promise<ClearAttemptsResult>;
}

/**
 * Rotations followed from the session an access token names. An access token
 * outlives only a few rotations, so a longer walk is treated as not live. The
 * client then refreshes. The bound also stops a caller who rotates in a loop
 * from making each later check expensive.
 */
export const MAX_ACCESS_ROTATIONS = 64;

/**
 * Every method that ends a session waits for the `writeWhileLive` calls of that
 * account that are already past their check. The wait is bounded. When it runs
 * out the method throws and no session has changed.
 */
export interface RefreshSessionRepository {
  findById(id: string): Promise<RefreshSession | null>;
  /** Stores a new session. End one with the methods below, which order the change. */
  save(session: RefreshSession): Promise<void>;
  revokeAllForUser(userId: UserId, revokedAt: bigint): Promise<void>;
  /**
   * True while the session an access token was issued for is active, or a
   * replacement rotated from it within MAX_ACCESS_ROTATIONS is. Rotation alone
   * therefore keeps earlier access tokens usable; sign-out and reuse detection
   * end them. Unknown sessions and sessions of another account are not live.
   */
  isSessionLive(sessionId: string, userId: UserId, now: bigint): Promise<boolean>;
  /**
   * Calls `write` once if the session is live, ordered against revocation on
   * every instance that shares the store. A revocation that has completed is
   * seen, and one that has not completed cannot complete until `write` returned.
   * So nothing is written after a sign-out reports success.
   *
   * `write` runs in the same turn as the check and must not wait for a client.
   * False means not live and not written. Waiting is bounded: past the bound this
   * throws. A throw does not prove that `write` was not called, because the store
   * can also fail after it.
   */
  writeWhileLive(
    sessionId: string,
    userId: UserId,
    now: bigint,
    write: () => void,
  ): Promise<boolean>;
  /**
   * Revokes an account's session and every replacement rotated from it, for a
   * caller that proved the session with a verified access token. It takes the
   * same account lock as rotation, so a concurrent replacement is not missed.
   *
   * `remainingMs` is the time the caller still has for waiting. The store reads it
   * before each wait, never waits for longer, and once it runs out throws with
   * nothing revoked. Without it only the store's own limits apply.
   */
  endOwnedSession(
    sessionId: string,
    userId: UserId,
    now: bigint,
    remainingMs?: () => number,
  ): Promise<void>;
  /**
   * Revokes the presented session and every replacement rotated from it.
   * The account row is locked before the session rows, matching rotation.
   * `remainingMs` is as for `endOwnedSession`.
   */
  endSession(
    sessionId: string,
    now: bigint,
    presentedSecretHash: string,
    remainingMs?: () => number,
  ): Promise<"ended" | "rejected">;
  /**
   * Consumes an active refresh session at most once and inserts its replacement
   * in the same transaction. `decide` and `beforeCommit` run while that account
   * is locked. They must not take another database lock. A throw from either
   * rolls the consumption back.
   */
  rotate(
    sessionId: string,
    now: bigint,
    decide: (current: RefreshSession | null) => RotationDecision | Promise<RotationDecision>,
    beforeCommit?: (replacement: RefreshSession) => Promise<void>,
  ): Promise<RefreshRotation>;
}
