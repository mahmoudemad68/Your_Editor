import type { Pool } from "pg";

/** How long a worker waits for a migration after the database first said that it is missing. */
export const SCHEMA_WAIT_LIMIT_MS = 600_000;
const POLL_MS = 1_000;
const LOG_EVERY_MS = 30_000;

export class SchemaMissingError extends Error {
  constructor(readonly missing: readonly string[]) {
    super(`The database schema is older than this worker: ${missing.join(", ")}`);
    this.name = "SchemaMissingError";
  }
}

/** The `table.column` names that the database does not have. It asks the catalog and not
 * `schema_migrations`, because the worker needs the columns, whoever added them. */
export async function missingColumns(
  pool: Pick<Pool, "query">,
  required: readonly string[],
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT name FROM unnest($1::text[]) AS name WHERE NOT EXISTS (
       SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass(split_part(name, '.', 1))
         AND attname = split_part(name, '.', 2) AND attnum > 0 AND NOT attisdropped)`,
    [required],
  );
  return rows.map(({ name }) => name);
}

export interface SchemaWaitOptions {
  /** Called at the first answer that something is missing, and every 30 seconds from then on. */
  readonly onWaiting: (missing: readonly string[]) => void;
  readonly limitMs?: number;
  readonly pollMs?: number;
}

/**
 * Resolves to true when the database has every column, and to false when `signal` stops the wait.
 * Only the API applies migrations, and Compose starts the workers beside it. A worker calls this
 * before it takes its first job, so that a newer worker never fails a job on an older schema.
 * A database that cannot be reached is no answer: the worker keeps asking, as its consumer would.
 * @throws {SchemaMissingError} when the columns are still missing after `limitMs`.
 */
export async function waitForSchema(
  pool: Pick<Pool, "query">,
  required: readonly string[],
  signal: AbortSignal,
  { onWaiting, limitMs = SCHEMA_WAIT_LIMIT_MS, pollMs = POLL_MS }: SchemaWaitOptions,
): Promise<boolean> {
  let since: number | undefined,
    logged = -Infinity;
  while (!signal.aborted) {
    const missing = await missingColumns(pool, required).catch(() => undefined);
    if (signal.aborted) break;
    if (missing?.length === 0) return true;
    if (missing) {
      const now = performance.now();
      since ??= now;
      if (now - since >= limitMs) throw new SchemaMissingError(missing);
      if (now - logged >= LOG_EVERY_MS) {
        logged = now;
        onWaiting(missing);
      }
    }
    await pause(pollMs, signal);
  }
  return false;
}

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
