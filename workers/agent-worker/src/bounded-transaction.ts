import type { Pool, PoolClient } from "pg";
import type { TransactionSql } from "@editagent/job-queue";
import { ProviderError, boundedOperation } from "@editagent/agent-core";

/** Kept free at the end of an attempt for its rollback, and for the trips between two checks. */
const RESERVE_MS = 250;
const STATEMENT_MS = 1500;
/** A statement that would get less than this is not sent. PostgreSQL takes 0 for "no limit". */
const LEAST_STATEMENT_MS = 50;

/** The time of one attempt. It starts here, before the wait for a connection. */
export class AttemptBudget {
  private readonly end: number;
  /** The end of the attempt. After it nothing more is sent. */
  readonly signal: AbortSignal;
  /** The end of the work, which leaves time for the rollback. */
  private readonly working: AbortSignal;
  constructor(readonly ms: number) {
    this.end = performance.now() + ms;
    this.signal = AbortSignal.timeout(ms);
    this.working = AbortSignal.timeout(Math.max(1, ms - RESERVE_MS));
  }
  /** Waits for `work` as long as there is time. A later result is dropped. */
  async wait<T>(work: Promise<T>): Promise<T> {
    void work.catch(() => undefined);
    return boundedOperation(() => work, this.working);
  }
  left(): number {
    return this.end - performance.now();
  }
  /** What the server may take for the next statement: less than what is left, and less than the client
   * waits for it, so that the server gives up first and says so. */
  statementMs(clientMs: number | undefined): number {
    const ms = Math.floor(
      Math.min(STATEMENT_MS, this.left() - RESERVE_MS, (clientMs || Infinity) - RESERVE_MS),
    );
    if (ms < LEAST_STATEMENT_MS) throw new ProviderError("transport_unknown");
    return ms;
  }
}

/** Runs `work` in one transaction on one connection, inside `budget`. Its result is committed, and
 * nothing is when the result is null or an error.
 *
 * A client that stops waiting does not stop a statement: PostgreSQL would finish it later, and commit
 * it. So the server has a limit for each statement and each lock, set again from what is left. This
 * returns after the server has confirmed the end of the transaction and of its locks. When there is no
 * confirmation in time the connection is closed, and nobody uses it again. The limits then end what the
 * server still does. Only a COMMIT that was sent has an unknown outcome then. */
export async function boundedTransaction<T>(
  pool: Pool,
  budget: AttemptBudget,
  work: (sql: TransactionSql) => Promise<T | null>,
): Promise<T | null> {
  const connecting = pool.connect();
  let db: PoolClient;
  try {
    db = await budget.wait(connecting);
  } catch (error) {
    // It may still come. Then it goes back unused.
    void connecting.then(
      (late) => late.release(),
      () => undefined,
    );
    throw error;
  }
  // The work may leave this connection idle, and nothing else listens for its loss meanwhile. The next
  // statement on it fails.
  const lost = () => undefined;
  db.on("error", lost);
  const send: TransactionSql["query"] = async (text, values) => {
    budget.signal.throwIfAborted();
    return db.query(text, values);
  };
  const sql: TransactionSql = {
    async query(text, values) {
      const ms = budget.statementMs(pool.options.query_timeout);
      await send(
        "SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$2,true)",
        [String(ms), String(Math.floor(ms * 0.8))],
      );
      // That trip took time as well.
      if (budget.left() < ms) throw new ProviderError("transport_unknown");
      return send(text, values);
    },
  };
  let ended = false;
  const transaction = async () => {
    try {
      await send("BEGIN");
      // Ends the transaction of a worker that is gone. A live one never waits this long.
      await send("SELECT set_config('idle_in_transaction_session_timeout',$1,true)", [
        String(budget.ms),
      ]);
      const result = await work(sql);
      if (result === null) await send("ROLLBACK");
      else await sql.query("COMMIT");
      ended = true;
      return result;
    } catch (error) {
      await send("ROLLBACK").then(
        () => (ended = true),
        () => undefined,
      );
      throw error;
    }
  };
  try {
    return await boundedOperation(transaction, budget.signal);
  } finally {
    if (ended) db.off("error", lost);
    db.release(!ended);
  }
}
