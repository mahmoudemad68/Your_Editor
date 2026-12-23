import { timingSafeEqual } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  AccountEmailConflict,
  type ClearAttemptsResult,
  type FailedAttemptResult,
  MAX_ACCESS_ROTATIONS,
  RefreshSession,
  type RefreshRotation,
  type RefreshSessionRepository,
  type RotationDecision,
  User,
  type UserId,
  type UserRepository,
} from "@editagent/domain";
import { type Pool, type PoolClient } from "pg";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { beginWithBudget, changeBudget, type TransactionBudget } from "./database-pool.js";

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  operator_role: string | null;
  failed_login_count: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  id: string;
  user_id: string;
  secret_hash: string;
  rotated_from_id: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: UserId): Promise<User | null> {
    const result = await this.pool.query<UserRow>(USER_SELECT + " WHERE id = $1", [id]);
    return result.rows[0] === undefined ? null : toUser(result.rows[0]);
  }

  async findByEmail(email: string): Promise<User | null> {
    const result = await this.pool.query<UserRow>(USER_SELECT + " WHERE email = $1", [email]);
    return result.rows[0] === undefined ? null : toUser(result.rows[0]);
  }

  async save(user: User): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO users (
           id, email, password_hash, operator_role, failed_login_count, locked_until, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           email = EXCLUDED.email,
           password_hash = EXCLUDED.password_hash,
           operator_role = EXCLUDED.operator_role,
           updated_at = EXCLUDED.updated_at`,
        [
          user.id,
          user.email,
          user.passwordHash,
          user.operatorRole,
          user.failedLoginCount,
          instantText(user.lockedUntil),
          instantText(user.createdAt),
          instantText(user.updatedAt),
        ],
      );
    } catch (error) {
      if (isEmailConflict(error)) {
        throw new AccountEmailConflict();
      }
      throw error;
    }
  }

  async recordFailedAttempt(
    id: UserId,
    now: bigint,
    limit: number,
    lockForMs: bigint,
  ): Promise<FailedAttemptResult> {
    const updated = await this.pool.query(
      `UPDATE users
       SET failed_login_count = failed_login_count + 1,
           locked_until = CASE
             WHEN failed_login_count + 1 >= $2::integer THEN $3::bigint
             ELSE locked_until
           END,
           updated_at = $4::bigint
       WHERE id = $1
         AND (locked_until IS NULL OR locked_until <= $4::bigint)`,
      [id, limit, (now + lockForMs).toString(), now.toString()],
    );
    if ((updated.rowCount ?? 0) === 1) {
      return "recorded";
    }
    const existing = await this.pool.query("SELECT id FROM users WHERE id = $1", [id]);
    return (existing.rowCount ?? 0) === 1 ? "locked" : "missing";
  }

  async clearFailedAttempts(id: UserId, now: bigint): Promise<ClearAttemptsResult> {
    const updated = await this.pool.query(
      `UPDATE users
       SET failed_login_count = 0,
           locked_until = NULL,
           updated_at = $2::bigint
       WHERE id = $1
         AND (locked_until IS NULL OR locked_until <= $2::bigint)`,
      [id, now.toString()],
    );
    if ((updated.rowCount ?? 0) === 1) {
      return "cleared";
    }
    const existing = await this.pool.query("SELECT id FROM users WHERE id = $1", [id]);
    return (existing.rowCount ?? 0) === 1 ? "locked" : "missing";
  }
}

const USER_SELECT = `SELECT id::text AS id, email, password_hash, operator_role,
  failed_login_count, locked_until::text AS locked_until,
  created_at::text AS created_at, updated_at::text AS updated_at FROM users`;

function toUser(row: UserRow): User {
  return User.restore({
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    operatorRole: row.operator_role,
    failedLoginCount: row.failed_login_count,
    lockedUntil: row.locked_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export class PostgresRefreshSessionRepository implements RefreshSessionRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<RefreshSession | null> {
    const result = await this.pool.query<SessionRow>(
      `SELECT id::text AS id, user_id::text AS user_id, secret_hash,
              rotated_from_id::text AS rotated_from_id, expires_at::text AS expires_at,
              revoked_at::text AS revoked_at, created_at::text AS created_at
       FROM refresh_sessions WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row === undefined ? null : toSession(row);
  }

  async save(session: RefreshSession): Promise<void> {
    await this.pool.query(
      `INSERT INTO refresh_sessions (
         id, user_id, secret_hash, rotated_from_id, expires_at, revoked_at, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         revoked_at = CASE
           WHEN refresh_sessions.revoked_at IS NOT NULL THEN refresh_sessions.revoked_at
           WHEN EXCLUDED.revoked_at IS NULL THEN NULL
           ELSE GREATEST(EXCLUDED.revoked_at, refresh_sessions.created_at)
         END`,
      [
        session.id,
        session.userId,
        session.secretHash,
        session.rotatedFromId,
        instantText(session.expiresAt),
        instantText(session.revokedAt),
        instantText(session.createdAt),
      ],
    );
  }

  async revokeAllForUser(userId: UserId, revokedAt: bigint): Promise<void> {
    const client = await this.pool.connect();
    try {
      await beginWithBudget(client, REVOCATION_BUDGET);
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      await revokeActive(client, userId, revokedAt);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw revocationFailure(error);
    } finally {
      client.release();
    }
  }

  async isSessionLive(sessionId: string, userId: UserId, now: bigint): Promise<boolean> {
    return sessionLive(this.pool, sessionId, userId, now);
  }

  async writeWhileLive(
    sessionId: string,
    userId: UserId,
    now: bigint,
    write: () => void,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    // The server ends this connection if we hold the fence too long. With no query
    // in flight that arrives as an event, which would otherwise be uncaught.
    client.on("error", ignoreLostConnection);
    let lost = false;
    try {
      await client.query(BEGIN_FENCED_WRITE);
      await client.query(`SELECT pg_advisory_xact_lock_shared(${WRITE_FENCE})`, [userId]);
      const fencedAt = performance.now();
      // A separate statement: its snapshot is taken after the lock is granted, so it
      // sees the revocation the lock waited for.
      const live = await sessionLive(client, sessionId, userId, now);
      if (live) {
        if (performance.now() - fencedAt >= FENCE_USABLE_MS) {
          throw new Error("The session check took too long to write under.");
        }
        write();
      }
      await client.query("COMMIT");
      return live;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {
        lost = true;
      });
      throw error;
    } finally {
      client.removeListener("error", ignoreLostConnection);
      client.release(lost);
    }
  }

  async endOwnedSession(
    sessionId: string,
    userId: UserId,
    now: bigint,
    remainingMs?: () => number,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await beginWithBudget(client, revocationBudget(remainingMs));
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      await revokeLineage(client, sessionId, userId, now, remainingMs);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw revocationFailure(error);
    } finally {
      client.release();
    }
  }

  async rotate(
    sessionId: string,
    now: bigint,
    decide: (current: RefreshSession | null) => RotationDecision | Promise<RotationDecision>,
    beforeCommit?: (replacement: RefreshSession) => Promise<void>,
  ): Promise<RefreshRotation> {
    const client = await this.pool.connect();
    try {
      await beginWithBudget(client, REVOCATION_BUDGET);
      const preview = await client.query<SessionRow>(SESSION_SELECT + " WHERE id = $1", [
        sessionId,
      ]);
      const owner = preview.rows[0]?.user_id;
      let email: string | undefined;
      if (owner !== undefined) {
        const account = await client.query<{ email: string }>(
          "SELECT email FROM users WHERE id = $1 FOR UPDATE",
          [owner],
        );
        email = account.rows[0]?.email;
      }
      const locked = await client.query<SessionRow>(SESSION_SELECT + " WHERE id = $1", [sessionId]);
      const current = locked.rows[0] === undefined ? null : toSession(locked.rows[0]);
      const decision = await decide(current);
      if (decision.action === "reject" || current === null || email === undefined) {
        await client.query("COMMIT");
        return { outcome: "rejected" };
      }
      if (decision.action === "reuse" || !current.isActive(now)) {
        await revokeActive(client, current.userId, now);
        await client.query("COMMIT");
        return { outcome: "reused", userId: current.userId };
      }
      if (
        decision.replacement.userId !== current.userId ||
        decision.replacement.rotatedFromId !== current.id
      ) {
        throw new Error("Replacement session does not continue the presented session.");
      }
      const consumed = await client.query(
        `UPDATE refresh_sessions
         SET revoked_at = GREATEST($2::bigint, created_at)
         WHERE id = $1 AND revoked_at IS NULL AND expires_at > $2::bigint`,
        [current.id, now.toString()],
      );
      if ((consumed.rowCount ?? 0) !== 1) {
        await revokeActive(client, current.userId, now);
        await client.query("COMMIT");
        return { outcome: "reused", userId: current.userId };
      }
      await insertSession(client, decision.replacement);
      await beforeCommit?.(decision.replacement);
      await client.query("COMMIT");
      // The token is spent now. Nothing after this may need the database.
      return {
        outcome: "consumed",
        userId: current.userId,
        email,
        replacement: decision.replacement,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw revocationFailure(error);
    } finally {
      client.release();
    }
  }

  async endSession(
    sessionId: string,
    now: bigint,
    presentedSecretHash: string,
    remainingMs?: () => number,
  ): Promise<"ended" | "rejected"> {
    const client = await this.pool.connect();
    try {
      await beginWithBudget(client, revocationBudget(remainingMs));
      const preview = await client.query<SessionRow>(SESSION_SELECT + " WHERE id = $1", [
        sessionId,
      ]);
      const owner = preview.rows[0]?.user_id;
      if (owner === undefined) {
        await client.query("COMMIT");
        return "rejected";
      }
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [owner]);
      const locked = await client.query<SessionRow>(SESSION_SELECT + " WHERE id = $1", [sessionId]);
      const current = locked.rows[0];
      if (current === undefined || !sameSecretHash(current.secret_hash, presentedSecretHash)) {
        await client.query("COMMIT");
        return "rejected";
      }
      await revokeLineage(client, current.id, current.user_id, now, remainingMs);
      await client.query("COMMIT");
      return "ended";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw revocationFailure(error);
    } finally {
      client.release();
    }
  }
}

const SESSION_SELECT = `SELECT id::text AS id, user_id::text AS user_id, secret_hash,
  rotated_from_id::text AS rotated_from_id, expires_at::text AS expires_at,
  revoked_at::text AS revoked_at, created_at::text AS created_at
  FROM refresh_sessions`;

/**
 * Orders stream writes against revocation on all API instances. A write holds the
 * account's fence shared from before its session check until after the write. A
 * revocation takes it exclusively and keeps it until its commit is visible.
 * An advisory lock writes no row, so a check per event leaves no dead tuples.
 */
const WRITE_FENCE = "hashtextextended($1::text, 79)";

/**
 * PostgreSQL drops the fence of a writer that goes silent (a stopped process or a
 * lost network) after the idle limit, so it cannot block sign-out for ever. The
 * writer itself stops using the fence earlier, measured from before the idle limit
 * starts, so it never writes under a fence that the idle limit has dropped.
 */
const FENCE_USABLE_MS = 1500;
const BEGIN_FENCED_WRITE = `BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY;
  SET LOCAL statement_timeout = '1500ms';
  SET LOCAL idle_in_transaction_session_timeout = '2500ms'`;
/**
 * For every transaction that may revoke, from its start: a second sign-out waits for
 * the account row as long as the first waits for the fence. One lock wait is longer
 * than a silent writer can hold the fence (one statement and one idle limit). The
 * statement limit is longer still, so the lock limit is the one that ends a wait.
 */
const REVOCATION_BUDGET = { lockTimeoutMs: 5_000, statementTimeoutMs: 6_000 };

/** The same limits, cut to the time the caller has left for waiting. */
function revocationBudget(remainingMs?: () => number): TransactionBudget {
  if (remainingMs === undefined) return REVOCATION_BUDGET;
  const lockTimeoutMs = Math.min(REVOCATION_BUDGET.lockTimeoutMs, Math.floor(remainingMs()));
  if (lockTimeoutMs < 1) throw new DatabaseUnavailable(new Error("No time left for a lock."));
  return { lockTimeoutMs, statementTimeoutMs: lockTimeoutMs + 1_000 };
}
/** PostgreSQL's lock_not_available: lock_timeout ended the wait. */
const LOCK_NOT_AVAILABLE = "55P03";

/** An expired lock wait is a database that did not answer in time, as other limits are. */
function revocationFailure(error: unknown): unknown {
  return error instanceof Error && "code" in error && error.code === LOCK_NOT_AVAILABLE
    ? new DatabaseUnavailable(error)
    : error;
}

function ignoreLostConnection(): void {
  // The next query on the client reports it.
}

async function sessionLive(
  db: Pick<Pool | PoolClient, "query">,
  sessionId: string,
  userId: UserId,
  now: bigint,
): Promise<boolean> {
  // An active session ends the walk at once, so the usual check reads one row by key.
  const result = await db.query<{ live: boolean }>(
    `WITH RECURSIVE lineage AS (
       SELECT id, revoked_at, expires_at, 0 AS rotations
       FROM refresh_sessions WHERE id = $1 AND user_id = $2
       UNION ALL
       SELECT child.id, child.revoked_at, child.expires_at, lineage.rotations + 1
       FROM lineage
       JOIN refresh_sessions AS child
         ON child.rotated_from_id = lineage.id AND child.user_id = $2
       WHERE lineage.revoked_at IS NOT NULL AND lineage.rotations < $4::integer
     )
     SELECT EXISTS (
       SELECT 1 FROM lineage WHERE revoked_at IS NULL AND expires_at > $3::bigint
     ) AS live`,
    [sessionId, userId, now.toString(), MAX_ACCESS_ROTATIONS],
  );
  return result.rows[0]?.live === true;
}

/**
 * Waits for writes that already passed their check and holds back new ones until
 * this transaction ends. Every revocation calls it after the account row lock and
 * before it changes a session.
 */
async function fenceWrites(client: PoolClient, owner: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(${WRITE_FENCE})`, [owner]);
}

async function revokeActive(client: PoolClient, userId: UserId, revokedAt: bigint): Promise<void> {
  await fenceWrites(client, userId);
  await client.query(
    `UPDATE refresh_sessions
     SET revoked_at = GREATEST($2::bigint, created_at)
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, revokedAt.toString()],
  );
}

/** Revokes a session and every replacement rotated from it. The caller holds the account lock. */
async function revokeLineage(
  client: PoolClient,
  sessionId: string,
  owner: string,
  now: bigint,
  remainingMs?: () => number,
): Promise<void> {
  // The wait for the account row used some of the time that the fence may take.
  if (remainingMs !== undefined) await changeBudget(client, revocationBudget(remainingMs));
  await fenceWrites(client, owner);
  await client.query(
    `WITH RECURSIVE chain AS (
       SELECT id FROM refresh_sessions WHERE id = $1 AND user_id = $2
       UNION
       SELECT child.id
       FROM refresh_sessions AS child
       JOIN chain ON child.rotated_from_id = chain.id
     )
     UPDATE refresh_sessions
     SET revoked_at = GREATEST($3::bigint, created_at)
     WHERE id IN (SELECT id FROM chain) AND revoked_at IS NULL`,
    [sessionId, owner, now.toString()],
  );
}

async function insertSession(client: PoolClient, session: RefreshSession): Promise<void> {
  await client.query(
    `INSERT INTO refresh_sessions (
       id, user_id, secret_hash, rotated_from_id, expires_at, revoked_at, created_at
     ) VALUES ($1, $2, $3, $4, $5::bigint, $6::bigint, $7::bigint)`,
    [
      session.id,
      session.userId,
      session.secretHash,
      session.rotatedFromId,
      session.expiresAt.toString(),
      instantText(session.revokedAt),
      session.createdAt.toString(),
    ],
  );
}

function isEmailConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "constraint" in error &&
    error.code === "23505" &&
    error.constraint === "users_email_unique"
  );
}

function sameSecretHash(stored: string, presented: string): boolean {
  const left = Buffer.from(stored);
  const right = Buffer.from(presented);
  return left.length === right.length && timingSafeEqual(left, right);
}

function instantText(value: bigint | null): string | null {
  return value === null ? null : value.toString();
}

function toSession(row: SessionRow): RefreshSession {
  return RefreshSession.restore({
    id: row.id,
    userId: row.user_id,
    secretHash: row.secret_hash,
    rotatedFromId: row.rotated_from_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  });
}
