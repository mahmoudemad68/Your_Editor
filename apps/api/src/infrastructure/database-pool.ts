import type { ApiConfig } from "@editagent/shared";
import { Client, Pool, type PoolClient } from "pg";
import { DatabaseUnavailable } from "../application/database-unavailable.js";
import { applyMigrations } from "./migrate.js";

export type DatabasePoolConfig = Pick<
  ApiConfig,
  "databaseUrl" | "databaseConnectTimeoutMs" | "databaseStatementTimeoutMs"
>;

/**
 * PostgreSQL cancels a slow statement first, which keeps the connection usable.
 * The client gives up this much later, for a server that no longer answers.
 */
const QUERY_TIMEOUT_GRACE_MS = 500;

/**
 * How the API opens its pool for requests. Waiting for a connection and
 * waiting for a statement are both bounded, and either failure is reported as
 * DatabaseUnavailable. DATABASE_URL cannot change these limits.
 *
 * Two other pools exist. createTelemetryPool below is one. RedisJobEventPublisher in
 * packages/job-queue, which the workers share, opens its own. In the API it copies this
 * pool's options, so it gets the same client and cleaned URL, and it sets its own
 * shorter limits (250 ms).
 */
export function createDatabasePool(config: DatabasePoolConfig): Pool {
  return open(
    new BoundedPool({
      Client: BoundedClient,
      connectionString: withoutTimeouts(config.databaseUrl),
      connectionTimeoutMillis: config.databaseConnectTimeoutMs,
      statement_timeout: config.databaseStatementTimeoutMs,
      query_timeout: config.databaseStatementTimeoutMs + QUERY_TIMEOUT_GRACE_MS,
    }),
  );
}

/** Reads that only telemetry needs. They must cost a request next to nothing. */
export const TELEMETRY_LIMITS = {
  connections: 2,
  acquireMs: 75,
  statementMs: 100,
  queryGraceMs: 20,
} as const;

/**
 * A pool for telemetry reads, apart from the pool for requests, so that neither can use up
 * the connections of the other. It opens a connection only when one is needed. A deployment
 * with tighter limits than these keeps them.
 */
export function createTelemetryPool(config: DatabasePoolConfig): Pool {
  const statementMs = Math.min(TELEMETRY_LIMITS.statementMs, config.databaseStatementTimeoutMs);
  return open(
    new BoundedPool({
      Client: BoundedClient,
      connectionString: withoutTimeouts(config.databaseUrl),
      max: TELEMETRY_LIMITS.connections,
      connectionTimeoutMillis: Math.min(
        TELEMETRY_LIMITS.acquireMs,
        config.databaseConnectTimeoutMs,
      ),
      statement_timeout: statementMs,
      query_timeout: statementMs + TELEMETRY_LIMITS.queryGraceMs,
    }),
  );
}

/**
 * Applies startup migrations on their own connection. A migration may rebuild a
 * table or wait for a lock longer than any request should, so its statements have
 * no timeout, whatever the URL or the database role sets. Connecting is still bounded.
 */
export async function migrateDatabase(config: DatabasePoolConfig): Promise<void> {
  const unlimited = { text: NO_SERVER_TIMEOUTS, query_timeout: config.databaseConnectTimeoutMs };
  const pool = open(
    new Pool({
      connectionString: withoutTimeouts(config.databaseUrl),
      connectionTimeoutMillis: config.databaseConnectTimeoutMs,
      onConnect: (client) => client.query(unlimited),
      max: 1,
    }),
  );
  try {
    await applyMigrations(pool);
  } finally {
    await pool.end();
  }
}

const NO_SERVER_TIMEOUTS =
  "SET statement_timeout = 0; SET lock_timeout = 0; SET idle_in_transaction_session_timeout = 0";

/**
 * node-postgres lets a URL parameter replace the option of the same name. Remove the
 * two that would replace a limit set here. A limit inside the URL's `options` needs no
 * removal: PostgreSQL applies the startup parameter, or a later SET, over it.
 */
function withoutTimeouts(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  const names = ["statement_timeout", "query_timeout"].filter((name) => url.searchParams.has(name));
  // Serializing can change how other parts are escaped, so leave a clean URL as it is.
  if (names.length === 0) return databaseUrl;
  for (const name of names) url.searchParams.delete(name);
  return url.toString();
}

/** The same ceiling as DATABASE_STATEMENT_TIMEOUT_MS. */
const MAX_BUDGET_MS = 60_000;

export interface TransactionBudget {
  /** Longest one statement may run, including any wait for a lock. */
  readonly statementTimeoutMs: number;
  /** Longest wait for one lock. It must be the shorter limit; PostgreSQL then reports 55P03. */
  readonly lockTimeoutMs?: number;
}

/**
 * Starts a transaction whose statements get their own limits instead of the pool's.
 * Both sides change together: raising only the server's limit would leave the client
 * to give up first. The limits end with the transaction. Use it for an operation that
 * has a reason to wait longer than DATABASE_STATEMENT_TIMEOUT_MS.
 */
export function beginWithBudget(client: PoolClient, budget: TransactionBudget): Promise<void> {
  return applyBudget(client, budget, ["BEGIN"]);
}

/** Replaces the limits of a transaction that beginWithBudget started, from its next statement. */
export function changeBudget(client: PoolClient, budget: TransactionBudget): Promise<void> {
  return applyBudget(client, budget, []);
}

async function applyBudget(
  client: PoolClient,
  { statementTimeoutMs, lockTimeoutMs }: TransactionBudget,
  before: readonly string[],
): Promise<void> {
  const limits = [statementTimeoutMs, ...(lockTimeoutMs === undefined ? [] : [lockTimeoutMs])];
  if (limits.some((ms) => !Number.isInteger(ms) || ms < 1 || ms > MAX_BUDGET_MS))
    throw new RangeError(`A transaction budget must be 1 through ${MAX_BUDGET_MS} whole ms.`);
  if (lockTimeoutMs !== undefined && lockTimeoutMs >= statementTimeoutMs)
    throw new RangeError("The lock timeout must be shorter than the statement timeout.");
  await client.query(
    [
      ...before,
      `SET LOCAL statement_timeout = ${statementTimeoutMs}`,
      ...(lockTimeoutMs === undefined ? [] : [`SET LOCAL lock_timeout = ${lockTimeoutMs}`]),
    ].join("; "),
  );
  // Only pools from createDatabasePool have a client-side limit to change.
  if (client instanceof BoundedClient)
    client.transactionQueryTimeoutMs = statementTimeoutMs + QUERY_TIMEOUT_GRACE_MS;
}

/** An idle connection that drops emits `error`; unhandled, that ends the process. */
function open(pool: Pool): Pool {
  pool.on("error", () => undefined);
  return pool;
}

/* node-postgres overloads connect() and query() with callback forms that pg-pool
 * calls internally. Only the promise forms, which the application uses, are translated. */

class BoundedPool extends Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: Parameters<Pool["connect"]>[0]): void;
  override connect(callback?: Parameters<Pool["connect"]>[0]): Promise<PoolClient> | void {
    if (callback !== undefined) return super.connect(callback);
    return super.connect().catch(rethrow);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pg's overload set
  override query(...args: any[]): any {
    const result: unknown = Reflect.apply(super.query, this, args);
    return result instanceof Promise ? result.catch(rethrow) : result;
  }
}

class BoundedClient extends Client {
  /** Set by beginWithBudget. Dropped, like SET LOCAL, once the transaction has ended. */
  transactionQueryTimeoutMs: number | undefined;

  constructor(config?: ConstructorParameters<typeof Client>[0]) {
    super(config);
    // The pool listens only while a client is idle. Without this, a connection
    // lost in the middle of a transaction would end the process.
    this.on("error", () => undefined);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pg's overload set
  override query(...args: any[]): any {
    const result: unknown = Reflect.apply(super.query, this, this.withinBudget(args));
    if (!(result instanceof Promise)) return result;
    return result.catch((error: unknown) => {
      // After a client-side timeout the statement is still running. Reusing the
      // connection could hand its open transaction to another request, so close it:
      // the caller's ROLLBACK then fails at once and the pool drops the client.
      if (isConnectionFailure(error)) void this.end();
      return rethrow(error);
    });
  }

  private withinBudget([query, ...rest]: unknown[]): unknown[] {
    if (this.getTransactionStatus() === "I") this.transactionQueryTimeoutMs = undefined;
    const limit = this.transactionQueryTimeoutMs;
    if (limit === undefined) return [query, ...rest];
    if (typeof query === "string") return [{ text: query, query_timeout: limit }, ...rest];
    return [{ query_timeout: limit, ...(query as object) }, ...rest];
  }
}

function rethrow(error: unknown): never {
  throw isConnectionFailure(error) || errorCode(error) === QUERY_CANCELED
    ? new DatabaseUnavailable(error)
    : error;
}

/** statement_timeout or an operator's cancel. The connection itself is healthy. */
const QUERY_CANCELED = "57014";

const CONNECTION_FAILURE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "53300", // too_many_connections
]);

/** node-postgres 8 reports these without a code. */
const CONNECTION_FAILURE_MESSAGES = new Set([
  "timeout expired",
  "timeout exceeded when trying to connect",
  "Query read timeout",
  "Connection terminated",
  "Connection terminated unexpectedly",
  "Connection terminated due to connection timeout",
  "Client was closed and is not queryable",
  "Client has encountered a connection error and is not queryable",
]);

function isConnectionFailure(error: unknown): boolean {
  const code = errorCode(error);
  if (code !== undefined) {
    // SQLSTATE class 08 is connection_exception.
    return CONNECTION_FAILURE_CODES.has(code) || /^08[0-9A-Z]{3}$/.test(code);
  }
  return error instanceof Error && CONNECTION_FAILURE_MESSAGES.has(error.message);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
