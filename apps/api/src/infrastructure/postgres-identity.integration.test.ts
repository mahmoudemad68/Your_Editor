import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  createUuidV7,
  instant,
  MAX_ACCESS_ROTATIONS,
  RefreshSession,
  User,
  userId,
  type UserId,
} from "@editagent/domain";
import { Pool } from "pg";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { Argon2idHasher } from "./argon2id-hasher.js";
import { createDatabasePool } from "./database-pool.js";
import { advisoryWaiters, holdStatement } from "../fixtures/held-pool.js";
import { applyMigrations } from "./migrate.js";
import {
  PostgresRefreshSessionRepository,
  PostgresUserRepository,
} from "./postgres-identity-repository.js";

const TEST_DATABASE = "editagent_us118";

function adminUrl(): string {
  return (
    process.env["DATABASE_URL"] ??
    "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent"
  );
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function newId(): string {
  return createUuidV7(1_700_000_000_000, randomBytes(10));
}

describe("Postgres identity", { concurrency: 1 }, () => {
  let pool: Pool;
  let users: PostgresUserRepository;
  let sessions: PostgresRefreshSessionRepository;

  before(async () => {
    const admin = new Pool({ connectionString: adminUrl() });
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
    await admin.end();
    pool = new Pool({ connectionString: withDatabase(adminUrl(), TEST_DATABASE) });
    await applyMigrations(pool);
    users = new PostgresUserRepository(pool);
    sessions = new PostgresRefreshSessionRepository(pool);
  });

  after(async () => {
    await pool.end();
  });

  test("registration persists an argon2id hash and rejects plaintext", async () => {
    const hasher = new Argon2idHasher();
    const password = "correct-horse-battery";
    const id = userId(newId());
    const created = User.create(
      id,
      "Owner@Example.test",
      await hasher.hash(password),
      instant(10n),
    );
    await users.save(created.recordFailedLogin(instant(11n), 5, 100n));
    const stored = await users.findByEmail("owner@example.test");
    assert.ok(stored);
    assert.equal(stored.id, id);
    assert.equal(stored.passwordHash.startsWith("$argon2id$"), true);
    assert.equal(stored.passwordHash.includes(password), false);
    assert.equal(stored.failedLoginCount, 1);
    assert.equal(await hasher.verify(stored.passwordHash, password), true);
    const raw = await pool.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = $1",
      [id],
    );
    assert.equal(raw.rows[0]?.password_hash, stored.passwordHash);
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO users (id, email, password_hash, failed_login_count, created_at, updated_at)
           VALUES ($1, 'plain@example.test', 'plaintext-password', 0, 10, 10)`,
          [newId()],
        ),
      /users_password_argon2id/,
    );
  });

  test("a refresh session stores the secret hash and revocation covers the account", async () => {
    const owner = await users.findByEmail("owner@example.test");
    assert.ok(owner);
    const session = RefreshSession.issue(
      newId(),
      owner.id,
      "a".repeat(64),
      instant(10n),
      instant(40n),
      null,
    );
    await sessions.save(session);
    const restored = await sessions.findById(session.id);
    assert.equal(restored?.secretHash, session.secretHash);
    assert.equal(restored?.isActive(instant(20n)), true);
    await sessions.revokeAllForUser(owner.id, instant(30n));
    const revoked = await sessions.findById(session.id);
    assert.equal(revoked?.revokedAt, 30n);
    assert.equal(revoked?.isActive(instant(30n)), false);
  });

  test("access follows rotation, and sign-out or revocation ends it", async () => {
    const owner = await users.findByEmail("owner@example.test");
    assert.ok(owner);
    const stranger = userId(newId());
    const hash = "b".repeat(64);
    const issue = async (now: bigint): Promise<string> => {
      const session = RefreshSession.issue(newId(), owner.id, hash, now, now + 1_000n);
      await sessions.save(session);
      return session.id;
    };
    const rotate = async (parent: string, now: bigint): Promise<string> => {
      const id = newId();
      const rotation = await sessions.rotate(parent, now, () => ({
        action: "replace",
        replacement: RefreshSession.issue(id, owner.id, hash, now, now + 1_000n, parent),
      }));
      assert.equal(rotation.outcome, "consumed");
      return id;
    };
    const live = (id: string, now: bigint, actor = owner.id) =>
      sessions.isSessionLive(id, actor, now);

    const first = await issue(100n);
    const bystander = await issue(100n);
    assert.equal(await live(first, 100n), true);
    assert.equal(await live(first, 100n, stranger), false);
    assert.equal(await live(newId(), 100n), false);
    assert.equal(await live(first, 1_100n), false, "expired");
    const second = await rotate(first, 200n);
    const third = await rotate(second, 300n);
    for (const id of [first, second, third]) assert.equal(await live(id, 300n), true);

    await sessions.endOwnedSession(first, stranger, 400n);
    assert.equal(await live(third, 400n), true, "another account cannot end the session");
    assert.equal(await sessions.endSession(third, 400n, hash), "ended");
    for (const id of [first, second, third]) assert.equal(await live(id, 400n), false);
    assert.equal(await live(bystander, 400n), true);

    const root = await issue(500n);
    const leaf = await rotate(root, 500n);
    await sessions.endOwnedSession(root, owner.id, 600n);
    assert.equal(await live(root, 600n), false);
    assert.equal(await live(leaf, 600n), false);
    assert.equal((await sessions.findById(leaf))?.revokedAt, 600n);
    assert.equal(await live(bystander, 600n), true);

    let last = await issue(700n);
    const chain = [last];
    for (let rotations = 0; rotations <= MAX_ACCESS_ROTATIONS; rotations += 1) {
      last = await rotate(last, 700n);
      chain.push(last);
    }
    assert.equal(await live(chain[1]!, 700n), true);
    assert.equal(await live(chain[0]!, 700n), false, "past the rotation bound");

    await sessions.revokeAllForUser(owner.id, 800n);
    assert.equal(await live(bystander, 800n), false);
    assert.equal(await live(last, 800n), false);
  });

  // Each repository below has its own pool, as two API instances do.
  const withOtherInstance = async (
    run: (other: Pool, session: () => Promise<{ id: string; owner: UserId }>) => Promise<void>,
  ): Promise<void> => {
    const owner = await users.findByEmail("owner@example.test");
    assert.ok(owner);
    const other = new Pool({ connectionString: withDatabase(adminUrl(), TEST_DATABASE) });
    // One test has the server end a connection of this pool.
    other.on("error", () => undefined);
    try {
      await run(other, async () => {
        const session = RefreshSession.issue(newId(), owner.id, "c".repeat(64), 1_000n, 2_000n);
        await sessions.save(session);
        return { id: session.id, owner: owner.id };
      });
    } finally {
      await other.end();
    }
  };
  const revocations: Record<
    string,
    (repository: PostgresRefreshSessionRepository, id: string, owner: UserId) => Promise<unknown>
  > = {
    endOwnedSession: (repository, id, owner) => repository.endOwnedSession(id, owner, 1_100n),
    endSession: (repository, id) => repository.endSession(id, 1_100n, "c".repeat(64)),
    revokeAllForUser: (repository, _id, owner) => repository.revokeAllForUser(owner, 1_100n),
    "refresh reuse": (repository, id) => repository.rotate(id, 1_100n, () => ({ action: "reuse" })),
  };

  test("a revocation cannot commit between another instance's session check and its write", async () => {
    await withOtherInstance(async (other, issue) => {
      for (const [name, revoke] of Object.entries(revocations)) {
        const { id, owner } = await issue();
        const held = holdStatement(other, "AS live", "after");
        const writer = new PostgresRefreshSessionRepository(held.pool);
        const order: string[] = [];
        const writing = writer.writeWhileLive(id, owner, 1_100n, () => order.push("write"));
        await held.reached();
        const revoking = revoke(sessions, id, owner).then(() => order.push("revoked"));
        try {
          await advisoryWaiters(pool, 1);
          assert.equal((await sessions.findById(id))?.revokedAt, null, name);
          assert.deepEqual(order, [], name);
        } finally {
          held.release();
        }
        assert.equal(await writing, true, name);
        await revoking;
        assert.deepEqual(order, ["write", "revoked"], name);
        assert.equal(
          await writer.writeWhileLive(id, owner, 1_100n, () => assert.fail(name)),
          false,
        );
      }
    });
  });

  test("a write that starts while a revocation commits waits for it and is refused", async () => {
    await withOtherInstance(async (other, issue) => {
      for (const [name, revoke] of Object.entries(revocations)) {
        const { id, owner } = await issue();
        const held = holdStatement(other, "COMMIT", "before");
        const revoking = revoke(new PostgresRefreshSessionRepository(held.pool), id, owner);
        await held.reached();
        // A plain lookup still answers from before the commit, so it cannot order a write.
        assert.equal(await sessions.isSessionLive(id, owner, 1_100n), true, name);
        const writing = sessions.writeWhileLive(id, owner, 1_100n, () => assert.fail(name));
        try {
          await advisoryWaiters(pool, 1);
        } finally {
          held.release();
        }
        assert.equal(await writing, false, name);
        await revoking;
      }
    });
  });

  test("rotation does not wait for a write, and the write still sees a live session", async () => {
    await withOtherInstance(async (other, issue) => {
      const { id, owner } = await issue();
      const held = holdStatement(other, "AS live", "after");
      let writes = 0;
      const writing = new PostgresRefreshSessionRepository(held.pool).writeWhileLive(
        id,
        owner,
        1_100n,
        () => writes++,
      );
      await held.reached();
      try {
        const replacement = RefreshSession.issue(
          newId(),
          owner,
          "c".repeat(64),
          1_100n,
          2_000n,
          id,
        );
        const rotation = await sessions.rotate(id, 1_100n, () => ({
          action: "replace",
          replacement,
        }));
        assert.equal(rotation.outcome, "consumed");
      } finally {
        held.release();
      }
      assert.equal(await writing, true);
      assert.equal(await sessions.writeWhileLive(id, owner, 1_100n, () => writes++), true);
      assert.equal(writes, 2);
    });
  });

  test("a silent writer neither blocks sign-out for ever nor writes after it", async () => {
    await withOtherInstance(async (other, issue) => {
      const { id, owner } = await issue();
      const held = holdStatement(other, "AS live", "after");
      const writing = new PostgresRefreshSessionRepository(held.pool).writeWhileLive(
        id,
        owner,
        1_100n,
        () => assert.fail("wrote under a fence PostgreSQL had dropped"),
      );
      // Attached now: the rejection can arrive before the assertion below.
      const refused = assert.rejects(writing, /took too long/);
      await held.reached();
      await sessions.endOwnedSession(id, owner, 1_100n);
      assert.equal(await sessions.isSessionLive(id, owner, 1_100n), false);
      held.release();
      await refused;
      assert.equal(other.totalCount, 0, "the dead connection is not reused");
    });
  });

  /**
   * Holds one lock of a new account for `heldMs` while every kind of revocation runs on
   * the API's own pool, whose 4 second statement limit is shorter than a revocation may
   * wait. Each kind has its own account, so that they run at the same time.
   */
  const revokeBehindLock = async (lock: "stream fence" | "account row", heldMs: number) => {
    const api = createDatabasePool({
      databaseUrl: withDatabase(adminUrl(), TEST_DATABASE),
      databaseConnectTimeoutMs: 2_000,
      databaseStatementTimeoutMs: 4_000,
    });
    const repository = new PostgresRefreshSessionRepository(api);
    const holder = await pool.connect();
    try {
      const accounts = await Promise.all(
        Object.entries(revocations).map(async ([name, revoke]) => {
          const owner = userId(newId());
          await users.save(
            User.create(owner, `${owner}@example.test`, "$argon2id$fixture", instant(10n)),
          );
          const root = RefreshSession.issue(newId(), owner, "c".repeat(64), 1_000n, 2_000n);
          const leaf = RefreshSession.issue(
            newId(),
            owner,
            "c".repeat(64),
            1_050n,
            2_000n,
            root.id,
          );
          await sessions.save(root);
          const rotation = await sessions.rotate(root.id, 1_050n, () => ({
            action: "replace",
            replacement: leaf,
          }));
          assert.equal(rotation.outcome, "consumed");
          return { name, owner, root: root.id, leaf: leaf.id, revoke };
        }),
      );
      await holder.query("BEGIN");
      for (const { owner } of accounts)
        await holder.query(
          lock === "account row"
            ? "SELECT id FROM users WHERE id = $1 FOR UPDATE"
            : "SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 79))",
          [owner],
        );
      const working = Promise.all(
        accounts.map(async ({ name, owner, root, leaf, revoke }) => {
          const started = performance.now();
          const error: unknown = await revoke(repository, root, owner).then(
            () => undefined,
            (reason: unknown) => reason,
          );
          const waited = performance.now() - started;
          const [first, second] = await Promise.all([
            sessions.findById(root),
            sessions.findById(leaf),
          ]);
          return { name, error, waited, root: first?.revokedAt, leaf: second?.revokedAt };
        }),
      );
      await delay(heldMs);
      await holder.query("ROLLBACK");
      const results = await working;
      assert.equal(api.idleCount, api.totalCount, "every connection went back to the pool");
      assert.ok(api.totalCount > 0, "an expired lock wait does not cost the connection");
      return results;
    } finally {
      holder.release(true);
      await api.end();
    }
  };

  for (const lock of ["stream fence", "account row"] as const) {
    test(`a revocation outlasts the API statement limit while it waits for the ${lock}`, async () => {
      for (const result of await revokeBehindLock(lock, 4_300)) {
        assert.equal(result.error, undefined, result.name);
        assert.ok(result.waited >= 4_200, `${result.name} took ${result.waited}ms`);
        assert.equal(result.root, 1_050n, `${result.name} keeps the rotation time`);
        assert.equal(result.leaf, 1_100n, result.name);
      }
    });

    test(`a revocation that cannot get the ${lock} in 5 seconds fails and changes no session`, async () => {
      for (const result of await revokeBehindLock(lock, 7_000)) {
        assert.ok(result.error instanceof DatabaseUnavailable, result.name);
        assert.equal((result.error.cause as { code?: string }).code, "55P03", result.name);
        assert.ok(
          result.waited >= 4_900 && result.waited < 7_000,
          `${result.name} took ${result.waited}ms`,
        );
        assert.equal(result.root, 1_050n, result.name);
        assert.equal(result.leaf, null, result.name);
      }
    });
  }

  test("the lineage walk has an index to follow", async () => {
    const index = await pool.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'refresh_sessions_rotated_from_id'",
    );
    assert.match(index.rows[0]?.indexdef ?? "", /\(rotated_from_id\)/);
  });

  test("a membership cannot name an account that was never registered", async () => {
    const projectId = newId();
    await pool.query(
      `INSERT INTO projects (id, name, created_at, updated_at) VALUES ($1, 'Launch', 10, 10)`,
      [projectId],
    );
    await assert.rejects(
      () =>
        pool.query(
          `INSERT INTO project_memberships (project_id, user_id, role, created_at)
           VALUES ($1, $2, 'owner', 10)`,
          [projectId, newId()],
        ),
      /project_memberships_user_id_fkey/,
    );
  });
});
