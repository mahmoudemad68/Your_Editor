import type { Pool, PoolClient } from "pg";

/**
 * A pool on which the `nth` statement containing `text` stalls until PostgreSQL
 * cancels it at the pool's statement limit. Every other statement runs normally, so
 * the database has recovered for the very next one. `pool` needs a statement limit.
 */
export function stallStatement(pool: Pool, text: string, nth = 1) {
  let seen = 0;
  const stalls = (sql: unknown) => String(sql).includes(text) && ++seen === nth;
  const wrap = <T extends Pool | PoolClient>(target: T): T =>
    new Proxy(target, {
      get(_target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key === "connect") return async () => wrap(await (target as Pool).connect());
        if (key !== "query") return value.bind(target) as unknown;
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, stalls(args[0]) ? ["SELECT pg_sleep(60)"] : args);
      },
    });
  return { pool: wrap(pool), stalled: () => seen >= nth };
}
