import assert from "node:assert/strict";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { BullMqJobQueue } from "./bullmq-job-queue.js";

const ID = "018fe277-6ec0-7000-8000-000000000001";

test("a queue with a command limit gives up on a Redis that does not answer", async (t) => {
  const sockets = new Set<Socket>();
  // It accepts every connection and says nothing.
  const silent = createServer((socket) => {
    sockets.add(socket.on("error", () => undefined).on("close", () => sockets.delete(socket)));
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    silent.close();
    for (const socket of sockets) socket.destroy();
  });
  const url = `redis://127.0.0.1:${(silent.address() as AddressInfo).port}`;
  const limited = new BullMqJobQueue(url, { commandTimeoutMs: 200 }),
    patient = new BullMqJobQueue(url);
  try {
    const waiting = patient.requestCancel(ID).then(
      () => "answered",
      () => "failed",
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await Promise.race([
        limited.requestCancel(ID).then(
          () => "answered",
          () => "failed",
        ),
        delay(2000, "waiting"),
      ]);
      assert.equal(result, "failed");
    }
    // Every other queue still waits for Redis to come back.
    assert.equal(await Promise.race([waiting, delay(100, "waiting")]), "waiting");
  } finally {
    await Promise.all([limited.close(true), patient.close(true)]);
  }
});
