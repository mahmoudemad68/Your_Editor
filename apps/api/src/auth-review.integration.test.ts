import { GetCurrentUser } from "./application/current-user.js";
/**
 * Regressions for the confirmed code-review findings that do not need two processes.
 */
import "reflect-metadata";
import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createServiceLogger, type JsonLogger } from "@editagent/shared";
import { instant, type Instant, type JobEvent } from "@editagent/domain";
import {
  LoginUser,
  LogoutUser,
  RefreshAccess,
  RegisterUser,
} from "./application/authentication.js";
import { type Clock } from "./application/clock.js";
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from "./application/in-memory-identity.js";
import { InMemoryMediaAssetRepository } from "./application/in-memory-media-repository.js";
import { InMemoryProjectRepository } from "./application/in-memory-project-repository.js";
import { LoginRateLimit } from "./application/login-rate-limit.js";
import { MemoryObjectStorage } from "./application/memory-object-storage.js";
import { type ApiComposition } from "./app.module.js";
import { createApiApplication } from "./create-api-application.js";
import { advisoryWaiters, holdStatement } from "./fixtures/held-pool.js";
import { Argon2idHasher } from "./infrastructure/argon2id-hasher.js";
import { createDatabasePool, migrateDatabase } from "./infrastructure/database-pool.js";
import { JwtSessionTokens } from "./infrastructure/jwt-session-tokens.js";
import { NodeMediaAssetIdGenerator } from "./infrastructure/node-media-asset-id-generator.js";
import { NodeProjectIdGenerator } from "./infrastructure/node-project-id-generator.js";
import {
  PostgresRefreshSessionRepository,
  PostgresUserRepository,
} from "./infrastructure/postgres-identity-repository.js";
import { PostgresProjectRepository } from "./infrastructure/postgres-project-repository.js";
import { Pool, type PoolClient } from "pg";

const SECRET = "local-development-jwt-secret-32chars";
const PASSWORD = "correct-horse-battery";

class MutableClock implements Clock {
  now(): Instant {
    return instant(1_700_000_000_000n);
  }
}

async function start(
  trustedOrigins: readonly string[] = [],
  logger = createServiceLogger("api"),
): Promise<{
  base: string;
  close: () => Promise<void>;
}> {
  const clock = new MutableClock();
  const users = new InMemoryUserRepository();
  const sessions = new InMemoryRefreshSessionRepository(users);
  const passwords = new Argon2idHasher();
  const tokens = new JwtSessionTokens(SECRET);
  const rateLimit = new LoginRateLimit(100, 60_000);
  const app = await createApiApplication(
    {
      projects: new InMemoryProjectRepository(),
      clock,
      ids: new NodeProjectIdGenerator(),
      media: new InMemoryMediaAssetRepository(),
      objects: new MemoryObjectStorage(),
      mediaIds: new NodeMediaAssetIdGenerator(),
      presignTtlSeconds: 900,
      auth: {
        currentUser: new GetCurrentUser(users),
        register: new RegisterUser(users, sessions, passwords, tokens, clock, rateLimit),
        login: new LoginUser(users, sessions, passwords, tokens, clock, rateLimit),
        refresh: new RefreshAccess(sessions, tokens, clock),
        logout: new LogoutUser(sessions, clock),
        tokens,
        sessions,
        now: () => clock.now(),
        cookieSecure: false,
        trustedOrigins,
        trustedProxies: [],
      },
    },
    undefined,
    logger,
  );
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a port");
  }
  return { base: `http://127.0.0.1:${address.port}`, close: () => app.close() };
}

test("an invalid registration email is HTTP 400 and a bad refresh id is HTTP 401", async () => {
  const api = await start(["http://app.example"]);
  try {
    const invalid = await fetch(`${api.base}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: "not-an-email", password: PASSWORD }),
    });
    assert.equal(invalid.status, 400);
    const body = (await invalid.json()) as { message: string };
    assert.match(body.message, /Email is not valid/);
    const foreign = await fetch(`${api.base}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ email: "owner@example.test", password: PASSWORD }),
    });
    assert.equal(foreign.status, 403);
    const refresh = await fetch(`${api.base}/auth/refresh`, {
      method: "POST",
      headers: {
        cookie: "editagent_refresh=not-a-uuid.secret; editagent_csrf=token",
        "x-editagent-csrf": "token",
      },
    });
    assert.equal(refresh.status, 401);
    const badLogin = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: "not-an-email", password: PASSWORD }),
    });
    const unknownLogin = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: "missing@example.test", password: PASSWORD }),
    });
    assert.equal(badLogin.status, 401);
    assert.equal(unknownLogin.status, 401);
    const badBody = (await badLogin.json()) as { message: string };
    const unknownBody = (await unknownLogin.json()) as { message: string };
    assert.deepEqual(badBody, unknownBody);
    assert.equal(JSON.stringify(badBody).includes("not-an-email"), false);
    assert.equal(JSON.stringify(badBody).toLowerCase().includes("valid"), false);
  } finally {
    await api.close();
  }
});

async function createDatabase(database: string): Promise<string> {
  const adminUrl =
    process.env["DATABASE_URL"] ??
    "postgresql://editagent:editagent-dev-password@127.0.0.1:5432/editagent";
  const admin = new Pool({ connectionString: adminUrl });
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${database}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function startPostgres(
  url: string,
  options: {
    readonly streams?: Pick<ApiComposition, "jobEvents" | "agentRuns">;
    /** What the session repository uses, so a test can pause it. */
    readonly sessionPool?: (pool: Pool) => Pool;
    readonly logger?: JsonLogger;
  } = {},
): Promise<{ base: string; pool: Pool; close: () => Promise<void> }> {
  // The pool of the real API with its default limits.
  const config = {
    databaseUrl: url,
    databaseConnectTimeoutMs: 2_000,
    databaseStatementTimeoutMs: 4_000,
  };
  await migrateDatabase(config);
  const pool = createDatabasePool(config);
  const clock = new MutableClock();
  const users = new PostgresUserRepository(pool);
  const sessions = new PostgresRefreshSessionRepository(options.sessionPool?.(pool) ?? pool);
  const passwords = new Argon2idHasher();
  const tokens = new JwtSessionTokens(SECRET);
  const rateLimit = new LoginRateLimit(100, 60_000);
  const app = await createApiApplication({
    ...options.streams,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    projects: new PostgresProjectRepository(pool),
    clock,
    ids: new NodeProjectIdGenerator(),
    media: new InMemoryMediaAssetRepository(),
    objects: new MemoryObjectStorage(),
    mediaIds: new NodeMediaAssetIdGenerator(),
    presignTtlSeconds: 900,
    auth: {
      currentUser: new GetCurrentUser(users),
      register: new RegisterUser(users, sessions, passwords, tokens, clock, rateLimit),
      login: new LoginUser(users, sessions, passwords, tokens, clock, rateLimit),
      refresh: new RefreshAccess(sessions, tokens, clock),
      logout: new LogoutUser(sessions, clock),
      tokens,
      sessions,
      now: () => clock.now(),
      cookieSecure: false,
      trustedOrigins: [],
      trustedProxies: [],
    },
  });
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a port");
  }
  return {
    base: `http://127.0.0.1:${address.port}`,
    pool,
    close: async () => {
      await app.close();
      await pool.end();
    },
  };
}

test("concurrent registration of one email is HTTP 409", async () => {
  const { base, close } = await startPostgres(
    await createDatabase("editagent_us118_register_race"),
  );
  try {
    const responses = await Promise.all(
      [0, 1].map(() =>
        fetch(`${base}/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "same@example.test", password: PASSWORD }),
        }),
      ),
    );
    const statuses = responses
      .map((response) => response.status)
      .sort((left, right) => left - right);
    assert.deepEqual(statuses, [201, 409]);
  } finally {
    await close();
  }
});

test("PostgreSQL sign-out refuses every access token of the session and no other", async () => {
  const { base, close } = await startPostgres(await createDatabase("editagent_issue79_sign_out"));
  try {
    const authenticate = async (action: string, email: string) => {
      const response = await fetch(`${base}/auth/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      assert.ok(response.ok, await response.clone().text());
      return sessionOf(response);
    };
    const post = (action: string, session: ReturnType<typeof sessionOf>) =>
      fetch(`${base}/auth/${action}`, {
        method: "POST",
        headers: { cookie: session.cookie, "x-editagent-csrf": session.csrf },
      });
    const read = async (session: ReturnType<typeof sessionOf>) =>
      (await fetch(`${base}/projects`, { headers: { cookie: session.cookie } })).status;
    const first = await authenticate("register", "owner@example.test");
    const elsewhere = await authenticate("login", "owner@example.test");
    const refreshed = await post("refresh", first);
    assert.equal(refreshed.status, 200);
    const second = sessionOf(refreshed);
    for (const session of [first, second, elsewhere]) assert.equal(await read(session), 200);
    assert.equal((await post("logout", second)).status, 204);
    assert.equal(await read(first), 401);
    assert.equal(await read(second), 401);
    assert.equal(await read(elsewhere), 200);
  } finally {
    await close();
  }
});

test("PostgreSQL sign-out and refresh reuse that cannot get their lock are a 503 that changes nothing", async () => {
  const lines: string[] = [];
  const logger = createServiceLogger(
    "api",
    new Writable({
      write(chunk, _encoding, callback) {
        lines.push(Buffer.from(chunk).toString("utf8"));
        callback();
      },
    }),
  );
  const { base, pool, close } = await startPostgres(
    await createDatabase("editagent_issue82_revocation_timeout"),
    { logger },
  );
  const post = (action: string, session: ReturnType<typeof sessionOf>, traceId = "retry") =>
    fetch(`${base}/auth/${action}`, {
      method: "POST",
      headers: {
        cookie: session.cookie,
        "x-editagent-csrf": session.csrf,
        "x-request-id": traceId,
      },
    });
  const read = async (session: ReturnType<typeof sessionOf>) =>
    (await fetch(`${base}/projects`, { headers: { cookie: session.cookie } })).status;
  /** A session that was rotated once, so its lineage has two rows. */
  const signIn = async (email: string) => {
    const registered = await fetch(`${base}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    assert.equal(registered.status, 201, await registered.clone().text());
    const { id } = (await registered.json()) as { id: string };
    const first = sessionOf(registered);
    const refreshed = await post("refresh", first);
    assert.equal(refreshed.status, 200);
    return { id, first, second: sessionOf(refreshed) };
  };
  const rows = async () =>
    (await pool.query("SELECT * FROM refresh_sessions ORDER BY id")).rows as unknown[];
  const holder = await pool.connect();
  try {
    const leaving = await signIn("leaving@example.test");
    const queued = await signIn("queued@example.test");
    const replayed = await signIn("replayed@example.test");
    const renewing = await signIn("renewing@example.test");
    const before = await rows();
    assert.equal(before.length, 8);

    // What a stuck stream holds, and what a stuck revocation of the same account holds.
    await holder.query("BEGIN");
    for (const { id } of [leaving, replayed])
      await holder.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1::text, 79))", [
        id,
      ]);
    for (const { id } of [queued, renewing])
      await holder.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [id]);
    const refused = async (traceId: string, request: Promise<Response>): Promise<void> => {
      const started = performance.now();
      const response = await request;
      const waited = performance.now() - started;
      assert.equal(response.status, 503, traceId);
      // One lock wait of 5 seconds, then slack for a loaded runner.
      assert.ok(waited >= 4_900 && waited < 7_500, `${traceId} took ${Math.round(waited)}ms`);
      assert.match(response.headers.get("content-type") ?? "", /^application\/problem\+json/);
      assert.deepEqual(await response.json(), {
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        detail: "The service is temporarily unavailable. Try again shortly.",
        traceId,
      });
      assert.deepEqual(response.headers.getSetCookie(), [], "the browser keeps its session");
    };
    await Promise.all([
      refused("sign-out-fence", post("logout", leaving.second, "sign-out-fence")),
      refused("sign-out-account", post("logout", queued.second, "sign-out-account")),
      refused("refresh-reuse", post("refresh", replayed.first, "refresh-reuse")),
      refused("refresh-current", post("refresh", renewing.second, "refresh-current")),
    ]);
    // Checked while the locks are still held, so nothing can finish late.
    assert.deepEqual(await rows(), before);
    await holder.query("ROLLBACK");
    assert.deepEqual(await rows(), before);

    await new Promise<void>((resolve) => {
      logger.flush(() => resolve());
    });
    const failures = lines.filter((line) => line.includes("request.failed"));
    assert.deepEqual(
      failures
        .map((line) => JSON.parse(line) as { traceId: string; status: number; errorCode: string })
        .map(({ traceId, status, errorCode }) => `${traceId} ${status} ${errorCode}`)
        .sort(),
      ["refresh-current", "refresh-reuse", "sign-out-account", "sign-out-fence"].map(
        (traceId) => `${traceId} 503 database_unavailable`,
      ),
    );
    assert.doesNotMatch(lines.join(""), /55P03|lock timeout|advisory|refresh_sessions/i);

    // The failed requests left working sessions: access, rotation and then sign-out.
    for (const { first, second } of [leaving, queued, renewing]) {
      for (const session of [first, second]) assert.equal(await read(session), 200);
      const refreshed = await post("refresh", second);
      assert.equal(refreshed.status, 200);
      const third = sessionOf(refreshed);
      assert.equal((await post("logout", third)).status, 204);
      for (const session of [first, second, third]) assert.equal(await read(session), 401);
      assert.equal((await post("refresh", third)).status, 401);
    }

    // The failed reuse was not forgotten: the same replay is detected again.
    assert.equal(await read(replayed.second), 200);
    assert.equal((await post("refresh", replayed.first)).status, 401);
    assert.equal(await read(replayed.second), 401);
    assert.equal((await post("refresh", replayed.second)).status, 401);
  } finally {
    holder.release(true);
    await close();
  }
});

/** The access token of one session with the refresh token of another. A sign-out ends both. */
function withRefreshTokenOf(
  access: ReturnType<typeof sessionOf>,
  refresh: ReturnType<typeof sessionOf>,
): ReturnType<typeof sessionOf> {
  const isRefresh = (pair: string) => pair.startsWith("editagent_refresh=");
  return {
    cookie: [
      ...access.cookie.split("; ").filter((pair) => !isRefresh(pair)),
      ...refresh.cookie.split("; ").filter(isRefresh),
    ].join("; "),
    csrf: access.csrf,
  };
}

/** Calls the auth routes as a browser with a cookie jar does. */
function authClient(base: string) {
  type Session = ReturnType<typeof sessionOf>;
  return {
    async authenticate(action: "register" | "login", email: string) {
      const response = await fetch(`${base}/auth/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      assert.ok(response.ok, await response.clone().text());
      return sessionOf(response);
    },
    post: (action: "refresh" | "logout", session: Session) =>
      fetch(`${base}/auth/${action}`, {
        method: "POST",
        headers: { cookie: session.cookie, "x-editagent-csrf": session.csrf },
      }),
    read: async (session: Session) =>
      (await fetch(`${base}/projects`, { headers: { cookie: session.cookie } })).status,
  };
}

test("PostgreSQL refresh on an exhausted pool consumes the token only if it answers with new cookies", async () => {
  let hold: ReturnType<typeof holdStatement> | undefined;
  const { base, pool, close } = await startPostgres(
    await createDatabase("editagent_issue82_refresh_commit"),
    { sessionPool: (inner) => (hold = holdStatement(inner, "COMMIT", "after")).pool },
  );
  const { authenticate, post, read } = authClient(base);
  let load: Array<Promise<PoolClient>> = [];
  try {
    assert.ok(hold);
    const first = await authenticate("register", "owner@example.test");
    const elsewhere = await authenticate("login", "owner@example.test");

    // The rotation has committed and still holds its connection. Other requests take
    // the rest of the pool, and one of them is next in line for this connection.
    const refreshing = post("refresh", first);
    await hold.reached();
    load = Array.from({ length: pool.options.max }, () => pool.connect());
    hold.release();
    const refreshed = await refreshing;
    assert.equal(refreshed.status, 200, await refreshed.clone().text());
    assert.equal(((await refreshed.json()) as { email: string }).email, "owner@example.test");
    const second = sessionOf(refreshed);

    // A refresh that cannot get a connection fails before it consumes anything.
    await Promise.all(load);
    const refused = await post("refresh", second);
    assert.equal(refused.status, 503);
    assert.deepEqual(refused.headers.getSetCookie(), []);

    for (const client of await Promise.all(load.splice(0))) client.release();
    const retried = await post("refresh", second);
    assert.equal(retried.status, 200, "the token of the refused refresh still works");
    for (const session of [first, second, sessionOf(retried), elsewhere])
      assert.equal(await read(session), 200);
  } finally {
    hold?.release();
    for (const client of await Promise.allSettled(load))
      if (client.status === "fulfilled") client.value.release();
    await close();
  }
});

test("PostgreSQL sign-out that ended only the access token's session is a 503 and can be repeated", async () => {
  const { base, pool, close } = await startPostgres(
    await createDatabase("editagent_issue82_sign_out_retry"),
  );
  const { authenticate, post, read } = authClient(base);
  const holder = await pool.connect();
  try {
    const access = await authenticate("register", "access@example.test");
    const refresh = await authenticate("register", "refresh@example.test");
    const both = withRefreshTokenOf(access, refresh);
    await holder.query("BEGIN");
    await holder.query("SELECT id FROM users WHERE email = 'refresh@example.test' FOR UPDATE");
    const refused = await post("logout", both);
    assert.equal(refused.status, 503);
    assert.deepEqual(
      refused.headers.getSetCookie(),
      [],
      "the browser keeps what it needs to retry",
    );
    assert.equal(await read(access), 401, "the first transaction took effect");
    assert.equal(await read(refresh), 200, "the second one did not");
    await holder.query("ROLLBACK");

    const repeated = await post("logout", both);
    assert.equal(repeated.status, 204);
    assert.match(repeated.headers.getSetCookie().join("\n"), /editagent_refresh=;/);
    for (const session of [access, refresh]) {
      assert.equal(await read(session), 401);
      assert.equal((await post("refresh", session)).status, 401);
    }
  } finally {
    holder.release(true);
    await close();
  }
});

test("PostgreSQL sign-out of two sessions shares one time limit and can be repeated", async () => {
  const { base, pool, close } = await startPostgres(
    await createDatabase("editagent_f45_sign_out_limit"),
  );
  const { authenticate, post, read } = authClient(base);
  const holders: PoolClient[] = [];
  const stop = new AbortController();
  try {
    const access = await authenticate("register", "access@example.test");
    const refresh = await authenticate("register", "refresh@example.test");
    const both = withRefreshTokenOf(access, refresh);
    // Every lock the sign-out needs, in the order it takes them. Each one is freed 4.5
    // seconds after the one before, so no single wait reaches its own 5 second limit.
    for (const email of ["access@example.test", "refresh@example.test"])
      for (const lock of [
        "SELECT id FROM users WHERE email = $1 FOR UPDATE",
        "SELECT pg_advisory_xact_lock_shared(hashtextextended(id::text, 79)) FROM users WHERE email = $1",
      ]) {
        const holder = await pool.connect();
        holders.push(holder);
        await holder.query("BEGIN");
        assert.equal((await holder.query(lock, [email])).rowCount, 1);
      }
    const started = performance.now();
    const freeing = (async () => {
      for (const holder of holders) {
        await delay(4_500, undefined, { signal: stop.signal });
        await holder.query("ROLLBACK");
      }
    })().catch((error: unknown) => {
      if (!stop.signal.aborted) throw error;
    });
    const refused = await post("logout", both);
    const waited = performance.now() - started;
    stop.abort();
    await freeing;
    assert.equal(refused.status, 503);
    assert.deepEqual(refused.headers.getSetCookie(), [], "the browser can repeat the sign-out");
    // The web proxy gives up at 15 seconds. The four waits would take 18.
    assert.ok(waited >= 9_900 && waited < 13_000, `took ${Math.round(waited)}ms`);
    assert.equal(await read(access), 401, "one session may still use both its waits");
    assert.equal(await read(refresh), 200, "the other one is unchanged");

    for (const holder of holders) await holder.query("ROLLBACK");
    const repeated = await post("logout", both);
    assert.equal(repeated.status, 204);
    for (const session of [access, refresh]) {
      assert.equal(await read(session), 401);
      assert.equal((await post("refresh", session)).status, 401);
    }
  } finally {
    stop.abort();
    for (const holder of holders) holder.release(true);
    await close();
  }
});

/** Both event routes over fake event sources: only the session store is under test. */
function eventSources() {
  const live = new Set<(event: JobEvent) => void>();
  const steps: Array<{ id: string; sequence: number }> = [];
  const id = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4b";
  return {
    streams: {
      jobEvents: {
        async subscribe(_project, receive) {
          live.add(receive);
          return {
            async close() {
              live.delete(receive);
            },
          };
        },
        async close() {},
      },
      agentRuns: {
        get: async () => ({}),
        events: async (_actor: string, _project: string, _run: string, after?: string) =>
          steps.filter((step) => step.sequence > Number(after?.split(".")[0] ?? 0)),
      } as unknown as NonNullable<ApiComposition["agentRuns"]>,
    } satisfies Pick<ApiComposition, "jobEvents" | "agentRuns">,
    publish(projectId: string, sequence: number) {
      steps.push({ id, sequence });
      for (const receive of live)
        receive({
          schemaVersion: 1,
          eventId: `${id}:${sequence}`,
          sequence,
          jobId: id,
          projectId,
          jobType: "sample.progress",
          attempt: 1,
          occurredAt: "2026-01-01T00:00:00.000Z",
          kind: "state",
          status: "Running",
        } as JobEvent);
    },
  };
}

for (const kind of ["JobEvent", "AgentRun"] as const) {
  for (const first of ["write", "sign-out"] as const) {
    test(`PostgreSQL ${kind} SSE across two API instances: ${first} first, nothing written after sign-out succeeds`, async () => {
      const url = await createDatabase(
        `editagent_issue79_${kind}_${first === "write" ? 1 : 2}`.toLowerCase(),
      );
      const sources = eventSources();
      // Instance A streams, instance B signs out. The one that goes first is paused
      // at its critical point: A between check and write, or B before its commit.
      let hold: ReturnType<typeof holdStatement> | undefined;
      const paused = (text: string, when: "before" | "after") => ({
        sessionPool: (pool: Pool) => (hold = holdStatement(pool, text, when)).pool,
      });
      const a = await startPostgres(url, {
        streams: sources.streams,
        ...(first === "write" ? paused("AS live", "after") : {}),
      });
      const b = await startPostgres(url, first === "write" ? {} : paused("COMMIT", "before"));
      try {
        assert.ok(hold);
        const registered = await fetch(`${b.base}/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "owner@example.test", password: PASSWORD }),
        });
        assert.equal(registered.status, 201, await registered.clone().text());
        const { cookie, csrf } = sessionOf(registered);
        const headers = { cookie, "x-editagent-csrf": csrf };
        const created = await fetch(`${b.base}/projects`, {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ name: "Launch" }),
        });
        assert.equal(created.status, 201, await created.clone().text());
        const { id } = (await created.json()) as { id: string };
        const stream = await fetch(
          `${a.base}/projects/${id}/${kind === "JobEvent" ? "jobs" : `agent-runs/${id}`}/events`,
          { headers: { cookie }, signal: AbortSignal.timeout(15_000) },
        );
        assert.equal(stream.status, 200);
        let text = "";
        const reading = (async () => {
          const decoder = new TextDecoder();
          for await (const chunk of stream.body!) text += decoder.decode(chunk as Uint8Array);
        })().catch(() => undefined); // AgentRun resets its socket.
        const signOut = () => fetch(`${b.base}/auth/logout`, { method: "POST", headers });

        let signingOut: Promise<Response>;
        if (first === "write") {
          sources.publish(id, 1);
          await hold.reached();
          signingOut = signOut();
        } else {
          signingOut = signOut();
          await hold.reached();
          sources.publish(id, 1);
        }
        try {
          await advisoryWaiters(a.pool, 1);
          const live = await a.pool.query(
            "SELECT 1 FROM refresh_sessions WHERE revoked_at IS NULL",
          );
          assert.equal(live.rowCount, 1, "sign-out has not committed yet");
          assert.equal(text.includes("data: "), false);
        } finally {
          hold.release();
        }
        assert.equal((await signingOut).status, 204);
        sources.publish(id, 2);
        await reading;
        assert.equal(text.match(/^data: /gm)?.length ?? 0, first === "write" ? 1 : 0);
        assert.equal(text.includes('"sequence":2'), false);
      } finally {
        hold?.release();
        await a.close();
        await b.close();
      }
    });
  }
}

function sessionOf(response: Response): { cookie: string; csrf: string } {
  const names = ["editagent_access", "editagent_refresh", "editagent_csrf"];
  return {
    cookie: names
      .map((name) => `${name}=${encodeURIComponent(cookieValue(response, name))}`)
      .join("; "),
    csrf: cookieValue(response, "editagent_csrf"),
  };
}

function cookieValue(response: Response, name: string): string {
  const header = response.headers.getSetCookie?.().join("\n") ?? "";
  const match = header.match(new RegExp(`${name}=([^;\\n]+)`));
  return decodeURIComponent(match?.[1] ?? "");
}

test("login ignores a planted session, prefers bearer, and does not log secrets", async () => {
  const lines: string[] = [];
  const logger = createServiceLogger(
    "api",
    new Writable({
      write(chunk, _encoding, callback) {
        lines.push(Buffer.from(chunk).toString("utf8"));
        callback();
      },
    }),
  );
  const api = await start([], logger);
  try {
    const planted = "018f6b6e-7c3a-7111-8d3e-9c0b1a2d3e4f.attacker-secret";
    const owner = await fetch(`${api.base}/auth/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `editagent_refresh=${encodeURIComponent(planted)}; editagent_access=planted-access`,
      },
      body: JSON.stringify({ email: "owner@example.test", password: PASSWORD }),
    });
    assert.equal(owner.status, 201, await owner.clone().text());
    const ownerAccess = cookieValue(owner, "editagent_access");
    const ownerRefresh = cookieValue(owner, "editagent_refresh");
    const ownerCsrf = cookieValue(owner, "editagent_csrf");
    assert.equal(ownerRefresh.includes("attacker-secret"), false);
    assert.equal(ownerAccess.includes("planted-access"), false);
    const other = await fetch(`${api.base}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "other@example.test", password: PASSWORD }),
    });
    assert.equal(other.status, 201, await other.clone().text());
    const otherAccess = cookieValue(other, "editagent_access");
    const created = await fetch(`${api.base}/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${otherAccess}`,
        cookie: `editagent_access=${ownerAccess}; editagent_csrf=${ownerCsrf}`,
        "x-editagent-csrf": ownerCsrf,
      },
      body: JSON.stringify({ name: "Other footage" }),
    });
    assert.equal(created.status, 201, await created.clone().text());
    const project = (await created.json()) as { id: string };
    const ownerList = await fetch(`${api.base}/projects`, {
      headers: { cookie: `editagent_access=${ownerAccess}` },
    });
    const ownerBody = await ownerList.text();
    assert.equal(ownerList.status, 200);
    assert.equal(ownerBody.includes("Other footage"), false);
    const stolen = await fetch(`${api.base}/projects/${project.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer not-a-token",
        cookie: `editagent_access=${ownerAccess}; editagent_csrf=${ownerCsrf}`,
        "x-editagent-csrf": ownerCsrf,
      },
      body: JSON.stringify({ name: "Taken" }),
    });
    assert.equal(stolen.status, 401);
    await new Promise<void>((resolve) => {
      logger.flush(() => resolve());
    });
    const log = lines.join("\n");
    assert.equal(log.includes(PASSWORD), false);
    assert.equal(log.includes(ownerAccess), false);
    assert.equal(log.includes(ownerRefresh), false);
    assert.equal(log.includes(ownerCsrf), false);
    assert.equal(log.includes("attacker-secret"), false);
  } finally {
    await api.close();
  }
});

const CREDENTIAL_PATHS = [
  "/auth/login",
  "/auth/login/",
  "/AUTH/LOGIN",
  "/auth/login?x=1",
  "/auth/register",
  "/auth/register/",
  "/AUTH/REGISTER",
  "/auth/register?x=1",
];

test("every routed login and registration spelling refuses a cross-site origin", async () => {
  const api = await start(["http://app.example"]);
  try {
    for (const path of CREDENTIAL_PATHS) {
      const response = await fetch(`${api.base}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
          "x-forwarded-host": "app.example",
          "x-forwarded-proto": "https",
          "x-forwarded-for": "203.0.113.8",
        },
        body: JSON.stringify({ email: `path-${path.length}@example.test`, password: PASSWORD }),
      });
      assert.equal(response.status, 403, path);
      const setCookie = response.headers.getSetCookie?.().join("\n") ?? "";
      assert.equal(setCookie.includes("editagent_access"), false, path);
      assert.equal(setCookie.includes("editagent_refresh"), false, path);
      assert.equal(setCookie.includes("editagent_csrf"), false, path);
    }
    const registered = await fetch(`${api.base}/AUTH/REGISTER`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://app.example",
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ email: "Case@Example.test", password: PASSWORD }),
    });
    assert.equal(registered.status, 201, await registered.clone().text());
    const body = (await registered.json()) as { email: string };
    assert.equal(body.email, "case@example.test");
    const signedIn = await fetch(`${api.base}/auth/login?x=1`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://app.example",
        "sec-fetch-site": "same-site",
      },
      body: JSON.stringify({ email: "case@example.test", password: PASSWORD }),
    });
    assert.equal(signedIn.status, 200, await signedIn.clone().text());
    const setCookie = signedIn.headers.getSetCookie?.().join("\n") ?? "";
    assert.match(setCookie, /editagent_access=/);
  } finally {
    await api.close();
  }
});

test("registration rejects a malformed domain and login stays generic", async () => {
  const api = await start(["http://app.example"]);
  try {
    const rejected = [
      "a@b..com",
      "not-an-email",
      "a@b",
      "a@b.c",
      "foo@bar",
      "",
      "a b@example.com",
      `${"a".repeat(250)}@example.com`,
    ];
    for (const email of rejected) {
      const response = await fetch(`${api.base}/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://app.example" },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      assert.equal(response.status, 400, email);
    }
    const unknown = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: "missing@example.test", password: PASSWORD }),
    });
    const malformed = await fetch(`${api.base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: "a@b..com", password: PASSWORD }),
    });
    assert.equal(unknown.status, 401);
    assert.equal(malformed.status, 401);
    assert.deepEqual(await malformed.json(), await unknown.json());
    const accepted = await fetch(`${api.base}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: " Owner@Example.test ", password: PASSWORD }),
    });
    assert.equal(accepted.status, 201, await accepted.clone().text());
    const account = (await accepted.json()) as { email: string };
    assert.equal(account.email, "owner@example.test");
  } finally {
    await api.close();
  }
});

test("refresh and logout spellings outside the exact exemption still require CSRF", async () => {
  const api = await start(["http://app.example"]);
  try {
    const registered = await fetch(`${api.base}/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://app.example" },
      body: JSON.stringify({ email: "csrf-variant@example.test", password: PASSWORD }),
    });
    assert.equal(registered.status, 201, await registered.clone().text());
    const access = cookieValue(registered, "editagent_access");
    const refresh = cookieValue(registered, "editagent_refresh");
    const csrf = cookieValue(registered, "editagent_csrf");
    const cookie = `editagent_access=${access}; editagent_refresh=${refresh}; editagent_csrf=${csrf}`;
    for (const path of ["/auth/refresh/", "/AUTH/REFRESH", "/auth/logout/", "/AUTH/LOGOUT"]) {
      const response = await fetch(`${api.base}${path}`, {
        method: "POST",
        headers: { cookie },
      });
      assert.equal(response.status, 403, path);
      const setCookie = response.headers.getSetCookie?.().join("\n") ?? "";
      assert.equal(setCookie.includes("editagent_access="), false, path);
    }
    const project = await fetch(`${api.base}/projects/`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `editagent_access=${access}` },
      body: JSON.stringify({ name: "Blocked" }),
    });
    assert.equal(project.status, 403);
    const loggedOut = await fetch(`${api.base}/auth/logout`, {
      method: "POST",
      headers: { cookie, "x-editagent-csrf": csrf },
    });
    assert.equal(loggedOut.status, 204);
  } finally {
    await api.close();
  }
});
