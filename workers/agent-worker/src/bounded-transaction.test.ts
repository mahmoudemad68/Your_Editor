import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { AttemptBudget, boundedTransaction } from "./bounded-transaction.js";

/** A pool with one connection. `answer` decides about each statement, and undefined is an answer. */
function world(answer: (text: string) => Promise<unknown> | void, query_timeout?: number) {
  const sent: { text: string; values?: unknown[] }[] = [],
    released: unknown[] = [];
  const client = {
    on: () => undefined,
    off: () => undefined,
    query: async (text: string, values?: unknown[]) => {
      sent.push({ text, ...(values ? { values } : {}) });
      await answer(text);
      return { rows: [], rowCount: 0 };
    },
    release: (destroy?: unknown) => void released.push(destroy),
  } as unknown as PoolClient;
  const pool = { options: { query_timeout }, connect: async () => client } as unknown as Pool;
  return {
    pool,
    client,
    released,
    texts: () => sent.map(({ text }) => text).filter((text) => !text.includes("set_config")),
    /** The statement and lock limits in the order in which they were set. */
    limits: () =>
      sent
        .filter(({ text }) => text.includes("statement_timeout"))
        .map(({ values }) => values!.map((value) => Number(value))),
  };
}
const never = () => new Promise<never>(() => undefined);

test("a result is committed, and nothing is without one or after an error", async () => {
  for (const [work, last, outcome] of [
    [async () => "kept", "COMMIT", "kept"],
    [async () => null, "ROLLBACK", null],
    [async () => Promise.reject(new Error("refused")), "ROLLBACK", "refused"],
  ] as const) {
    const { pool, texts, released } = world(() => undefined);
    const result = await boundedTransaction<string>(pool, new AttemptBudget(3000), work).catch(
      (error: Error) => error.message,
    );
    assert.deepEqual([result, texts(), released], [outcome, ["BEGIN", last], [false]]);
  }
});

test("each statement has less time than is left, and less than the client waits", async () => {
  for (const [ms, clientMs, most] of [
    [3000, undefined, 1500],
    [3000, 0, 1500],
    [3000, 1000, 750],
    [1000, 2000, 750],
  ] as const) {
    const { pool, limits } = world(() => undefined, clientMs);
    await boundedTransaction(pool, new AttemptBudget(ms), async (sql) => {
      await sql.query("SELECT 1");
      await delay(100);
      return "kept";
    });
    assert.equal(limits().length, 2);
    for (const [statement, lock] of limits()) {
      assert.ok(Number.isInteger(statement) && Number.isInteger(lock));
      assert.ok(0 < lock! && lock! < statement! && statement! <= most, `${lock} ${statement}`);
    }
    if (ms === 1000) assert.ok(limits()[1]![0]! <= most - 90);
  }
});

test("a statement that has no time left is not sent", async () => {
  const { pool, texts, released } = world(() => undefined);
  await assert.rejects(
    boundedTransaction(pool, new AttemptBudget(400), async (sql) => {
      await delay(120);
      await sql.query("SELECT 1");
      return "kept";
    }),
    { code: "transport_unknown" },
  );
  assert.deepEqual([texts(), released], [["BEGIN", "ROLLBACK"], [false]]);
});

test("a connection without an answer is closed once, and a late answer sends nothing on it", async () => {
  let late = () => {};
  const { pool, texts, released } = world((text) =>
    text === "SELECT 1" ? new Promise<void>((resolve) => (late = resolve)) : undefined,
  );
  const attempt = boundedTransaction(pool, new AttemptBudget(400), async (sql) => {
    await sql.query("SELECT 1");
    await sql.query("SELECT 2");
    return "kept";
  });
  await Promise.all([assert.rejects(attempt, { code: "transport_unknown" }), delay(450)]);
  assert.deepEqual(released, [true]);
  late();
  await delay(50);
  assert.deepEqual([texts(), released], [["BEGIN", "SELECT 1"], [true]]);
});

test("a rollback without a confirmation closes the connection", async () => {
  const { pool, released } = world((text) =>
    text === "ROLLBACK" ? Promise.reject(new Error("connection lost")) : undefined,
  );
  await assert.rejects(
    boundedTransaction(pool, new AttemptBudget(3000), () => Promise.reject(new Error("first"))),
    /first/,
  );
  assert.deepEqual(released, [true]);
});

test("the wait for a connection has the same limit, and a late one goes back unused", async () => {
  const { client, texts, released } = world(() => undefined);
  let connected = (_: PoolClient) => {};
  const pool = {
    options: {},
    connect: () => new Promise<PoolClient>((resolve) => (connected = resolve)),
  } as unknown as Pool;
  await Promise.all([
    assert.rejects(boundedTransaction(pool, new AttemptBudget(400), never), {
      code: "transport_unknown",
    }),
    delay(450),
  ]);
  connected(client);
  await delay(10);
  assert.deepEqual([texts(), released], [[], [undefined]]);
});
