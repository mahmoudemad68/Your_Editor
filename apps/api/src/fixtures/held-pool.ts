import { type Pool, type PoolClient } from "pg";

/**
 * Pauses the first statement containing `text` that a connection checked out of
 * `pool` runs, so a test can place another instance's work at that exact point.
 * "before" pauses before the server sees the statement, "after" pauses once it has
 * run and before the caller sees the result. Statements on the pool itself pass.
 */
export function holdStatement(pool: Pool, text: string, when: "before" | "after") {
  let reach!: () => void, release!: () => void;
  const paused = new Promise<void>((resolve) => (reach = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  let armed = true;
  const hold = async () => {
    armed = false;
    reach();
    await gate;
  };
  const wrap = (client: PoolClient): PoolClient =>
    new Proxy(client, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "query") return value.bind(target) as unknown;
        return async (...args: unknown[]): Promise<unknown> => {
          const held = armed && String(args[0]).includes(text);
          if (held && when === "before") await hold();
          const result: unknown = await Reflect.apply(value, target, args);
          if (held && when === "after") await hold();
          return result;
        };
      },
    });
  const held = new Proxy(pool, {
    get(target, key) {
      if (key === "connect") return async () => wrap(await target.connect());
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
  /** Resolves at the pause. It rejects when nothing gets there, so a test cannot hang. */
  const reached = () => {
    let timer: ReturnType<typeof setTimeout>;
    const missed = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`No held connection ran ${text}.`)), 5000);
    });
    return Promise.race([paused, missed]).finally(() => clearTimeout(timer));
  };
  return { pool: held, reached, release };
}

/** Resolves once `count` sessions of this database wait for an advisory lock. */
export async function advisoryWaiters(pool: Pool, count: number): Promise<void> {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const waiting = await pool.query(
      `SELECT 1 FROM pg_locks JOIN pg_database ON pg_database.oid = pg_locks.database
       WHERE locktype = 'advisory' AND NOT granted AND datname = current_database()`,
    );
    if (waiting.rowCount === count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Expected ${count} advisory lock waiters.`);
}
