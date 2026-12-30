import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";

import { SchemaMissingError, waitForSchema } from "./schema-readiness.js";

const required = ["credits.id", "runs.mood"];
/** Each query gets the next answer. The last one repeats. */
function database(...answers: (readonly string[] | Error)[]) {
  let asked = 0;
  const query = async (_sql: string, values: unknown[]) => {
    assert.deepEqual(values, [required]);
    const answer = answers[Math.min(asked++, answers.length - 1)]!;
    if (answer instanceof Error) throw answer;
    return { rows: answer.map((name) => ({ name })) };
  };
  return { pool: { query } as unknown as Pool, asked: () => asked };
}
const never = new AbortController().signal;

test("a complete schema is ready at the first question, without a log line", async () => {
  const db = database([]);
  assert.equal(
    await waitForSchema(db.pool, required, never, { onWaiting: () => assert.fail("logged") }),
    true,
  );
  assert.equal(db.asked(), 1);
});

test("a worker waits for the columns and says once what is missing", async () => {
  const db = database(required, required, ["runs.mood"], []),
    logged: (readonly string[])[] = [];
  assert.equal(
    await waitForSchema(db.pool, required, never, {
      onWaiting: (missing) => logged.push(missing),
      pollMs: 1,
    }),
    true,
  );
  assert.equal(db.asked(), 4);
  assert.deepEqual(logged, [required]);
});

test("the wait is bounded, and a database that does not answer does not use it up", async () => {
  const down = new Error("connect ECONNREFUSED"),
    options = { onWaiting: () => undefined, pollMs: 2, limitMs: 0 };
  assert.equal(await waitForSchema(database(down, down, []).pool, required, never, options), true);
  await assert.rejects(
    waitForSchema(database(down, ["runs.mood"]).pool, required, never, options),
    (error) => error instanceof SchemaMissingError && /runs\.mood$/.test(error.message),
  );
});

test("a shutdown ends the wait at once", async () => {
  const stop = new AbortController(),
    started = performance.now();
  const waiting = waitForSchema(database(required).pool, required, stop.signal, {
    onWaiting: () => stop.abort(),
    pollMs: 60_000,
  });
  assert.equal(await waiting, false);
  assert.ok(performance.now() - started < 5_000);
});
