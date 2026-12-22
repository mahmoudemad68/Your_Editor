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
 * The only way apps/api opens a pool for requests. Waiting for a connection and
 * waiting for a statement are both bounded, and either failure is reported as
 * DatabaseUnavailable.
 */
export function createDatabasePool(config: DatabasePoolConfig): Pool {
  return open(
    new BoundedPool({
      Client: BoundedClient,
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: config.databaseConnectTimeoutMs,
      statement_timeout: config.databaseStatementTimeoutMs,
      query_timeout: config.databaseStatementTimeoutMs + QUERY_TIMEOUT_GRACE_MS,
    }),
  );
}

/**
 * Applies startup migrations on their own connection. A migration may rebuild a
 * table or wait for a lock longer than any request should, so its statements have
 * no timeout. Connecting is still bounded.
 */
export async function migrateDatabase(config: DatabasePoolConfig): Promise<void> {
  const pool = open(
    new Pool({
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: config.databaseConnectTimeoutMs,
      max: 1,
    }),
  );
  try {
    await applyMigrations(pool);
  } finally {
    await pool.end();
  }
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
  constructor(config?: ConstructorParameters<typeof Client>[0]) {
    super(config);
    // The pool listens only while a client is idle. Without this, a connection
    // lost in the middle of a transaction would end the process.
    this.on("error", () => undefined);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- pg's overload set
  override query(...args: any[]): any {
    const result: unknown = Reflect.apply(super.query, this, args);
    if (!(result instanceof Promise)) return result;
    return result.catch((error: unknown) => {
      // After a client-side timeout the statement is still running. Reusing the
      // connection could hand its open transaction to another request, so close it:
      // the caller's ROLLBACK then fails at once and the pool drops the client.
      if (isConnectionFailure(error)) void this.end();
      return rethrow(error);
    });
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
