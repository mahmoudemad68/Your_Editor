import { timingSafeEqual } from "node:crypto";
import {
  MAX_ACCESS_ROTATIONS,
  type ClearAttemptsResult,
  type FailedAttemptResult,
  type RefreshRotation,
  type RefreshSession,
  type RefreshSessionRepository,
  type RotationDecision,
  type User,
  type UserId,
  type UserRepository,
} from "@editagent/domain";

export class InMemoryUserRepository implements UserRepository {
  private readonly byId = new Map<string, User>();

  async findById(id: UserId): Promise<User | null> {
    return this.byId.get(id) ?? null;
  }

  async findByEmail(email: string): Promise<User | null> {
    for (const user of this.byId.values()) {
      if (user.email === email) {
        return user;
      }
    }
    return null;
  }

  async save(user: User): Promise<void> {
    this.byId.set(user.id, user);
  }

  async recordFailedAttempt(
    id: UserId,
    now: bigint,
    limit: number,
    lockForMs: bigint,
  ): Promise<FailedAttemptResult> {
    const user = this.byId.get(id);
    if (user === undefined) {
      return "missing";
    }
    if (user.isLocked(now)) {
      return "locked";
    }
    this.byId.set(id, user.recordFailedLogin(now, limit, lockForMs));
    return "recorded";
  }

  async clearFailedAttempts(id: UserId, now: bigint): Promise<ClearAttemptsResult> {
    const user = this.byId.get(id);
    if (user === undefined) {
      return "missing";
    }
    if (user.isLocked(now)) {
      return "locked";
    }
    if (user.failedLoginCount !== 0 || user.lockedUntil !== null) {
      this.byId.set(id, user.clearFailedLogins(now));
    }
    return "cleared";
  }
}

export class InMemoryRefreshSessionRepository implements RefreshSessionRepository {
  private readonly byId = new Map<string, RefreshSession>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly users: Pick<UserRepository, "findById">) {}

  async findById(id: string): Promise<RefreshSession | null> {
    return this.byId.get(id) ?? null;
  }

  async save(session: RefreshSession): Promise<void> {
    this.byId.set(session.id, session);
  }

  async revokeAllForUser(userId: UserId, revokedAt: bigint): Promise<void> {
    for (const session of this.byId.values()) {
      if (session.userId === userId) {
        this.byId.set(session.id, session.revoke(revokedAt));
      }
    }
  }

  async isSessionLive(sessionId: string, userId: UserId, now: bigint): Promise<boolean> {
    return this.live(sessionId, userId, now);
  }

  /** Check and write share one synchronous turn, so no revocation can fall between them. */
  async writeWhileLive(
    sessionId: string,
    userId: UserId,
    now: bigint,
    write: () => void,
  ): Promise<boolean> {
    if (!this.live(sessionId, userId, now)) {
      return false;
    }
    write();
    return true;
  }

  private live(sessionId: string, userId: UserId, now: bigint): boolean {
    let current = this.byId.get(sessionId);
    for (let rotations = 0; current?.userId === userId; rotations += 1) {
      if (current.isActive(now)) {
        return true;
      }
      if (current.revokedAt === null || rotations === MAX_ACCESS_ROTATIONS) {
        return false;
      }
      const parent: string = current.id;
      current = [...this.byId.values()].find((session) => session.rotatedFromId === parent);
    }
    return false;
  }

  async endOwnedSession(sessionId: string, userId: UserId, now: bigint): Promise<void> {
    await this.exclusive(async () => {
      if (this.byId.get(sessionId)?.userId === userId) {
        this.revokeLineage(sessionId, now);
      }
    });
  }

  async endSession(
    sessionId: string,
    now: bigint,
    presentedSecretHash: string,
  ): Promise<"ended" | "rejected"> {
    return this.exclusive(async () => {
      const current = this.byId.get(sessionId);
      if (current === undefined || !sameHash(current.secretHash, presentedSecretHash)) {
        return "rejected";
      }
      this.revokeLineage(sessionId, now);
      return "ended";
    });
  }

  async rotate(
    sessionId: string,
    now: bigint,
    decide: (current: RefreshSession | null) => RotationDecision | Promise<RotationDecision>,
    beforeCommit?: (replacement: RefreshSession) => Promise<void>,
  ): Promise<RefreshRotation> {
    return this.exclusive(async () => {
      const current = this.byId.get(sessionId) ?? null;
      const account = current === null ? null : await this.users.findById(current.userId);
      const decision = await decide(current);
      if (decision.action === "reject" || current === null || account === null) {
        return { outcome: "rejected" };
      }
      if (decision.action === "reuse" || !current.isActive(now)) {
        await this.revokeAllForUser(current.userId, now);
        return { outcome: "reused", userId: current.userId };
      }
      if (
        decision.replacement.userId !== current.userId ||
        decision.replacement.rotatedFromId !== current.id
      ) {
        throw new Error("Replacement session does not continue the presented session.");
      }
      const snapshot = new Map(this.byId);
      this.byId.set(current.id, current.revoke(now));
      this.byId.set(decision.replacement.id, decision.replacement);
      try {
        await beforeCommit?.(decision.replacement);
      } catch (error) {
        this.byId.clear();
        for (const [id, session] of snapshot) {
          this.byId.set(id, session);
        }
        throw error;
      }
      return {
        outcome: "consumed",
        userId: current.userId,
        email: account.email,
        replacement: decision.replacement,
      };
    });
  }

  private revokeLineage(sessionId: string, now: bigint): void {
    const chain = new Set<string>();
    const pending = [sessionId];
    while (pending.length > 0) {
      const id = pending.pop();
      if (id === undefined || chain.has(id)) {
        continue;
      }
      chain.add(id);
      for (const session of this.byId.values()) {
        if (session.rotatedFromId === id) {
          pending.push(session.id);
        }
      }
    }
    for (const id of chain) {
      const session = this.byId.get(id);
      if (session !== undefined) {
        this.byId.set(id, session.revoke(now));
      }
    }
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function sameHash(stored: string, presented: string): boolean {
  const left = Buffer.from(stored);
  const right = Buffer.from(presented);
  return left.length === right.length && timingSafeEqual(left, right);
}
