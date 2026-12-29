import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { userId } from "@editagent/domain";
import type { AgentApi } from "@editagent/agent-core";
import { AgentRunsController } from "./agent-runs.controller.js";
import { sessionGuard } from "../fixtures/session-guard.js";
import { bindActor, bindSessionGuard } from "./actor.js";
import { SSE_AUTHORIZATION_TIMEOUT_MS } from "./stream-deadline.js";

const id = "018fe277-6ec0-7000-8000-218222000000";
test("AgentRun SSE never trusts a bound identity without live session verification", async () => {
  const req = { headers: {} };
  bindActor(req, userId(id));
  const controller = new AgentRunsController({} as AgentApi);
  await assert.rejects(
    controller.events(id, id, req, {} as Parameters<AgentRunsController["events"]>[3]),
    /Sign in/,
  );
});
test(
  "AgentRun SSE bounds a stalled client and tears down its write",
  { timeout: 7000 },
  async () => {
    const req = { headers: {} };
    bindActor(req, userId(id));
    bindSessionGuard(
      req,
      sessionGuard(() => true),
    );
    const reply = Object.assign(new EventEmitter(), {
      setHeader() {},
      flushHeaders() {},
      write() {
        return false;
      },
      end() {},
      destroy() {
        destroyed++;
        reply.emit("close");
      },
    });
    let destroyed = 0;
    const controller = new AgentRunsController({
      events: async () => [],
      get: async () => {
        throw new Error("no event");
      },
    } as unknown as AgentApi);
    const before = Date.now();
    await controller.events(id, id, req, reply);
    assert.equal(destroyed, 1);
    assert.ok(Date.now() - before < 6500);
  },
);
test("invalid audit limits and cancellation payloads fail before the repository", () => {
  const controller = new AgentRunsController({} as AgentApi),
    req = {};
  bindActor(req, userId(id));
  for (const limit of ["0", "101", "-1", "2.5", "NaN", "10000000"])
    assert.throws(() => controller.audit(id, id, req, undefined, limit));
  assert.throws(() => controller.cancel(id, id, req, { tool: "arbitrary" }));
});
test("a disconnect during SSE headers cannot exhaust the actor stream quota", async () => {
  const req = { headers: {} };
  bindActor(req, userId(id));
  bindSessionGuard(
    req,
    sessionGuard(() => true),
  );
  const controller = new AgentRunsController({ events: async () => [] } as unknown as AgentApi);
  const broken = Object.assign(new EventEmitter(), {
    setHeader() {},
    flushHeaders() {
      throw new Error("closed transport");
    },
    write() {
      return false;
    },
    end() {},
    destroy() {
      broken.emit("close");
    },
  });
  for (let count = 0; count < 5; count++) await controller.events(id, id, req, broken);
  let written = false;
  const healthy = Object.assign(new EventEmitter(), {
    setHeader() {},
    flushHeaders() {},
    write(_chunk: string, callback: () => void) {
      written = true;
      callback();
      healthy.emit("close");
      return true;
    },
    end() {},
    destroy() {
      healthy.emit("close");
    },
  });
  await controller.events(id, id, req, healthy);
  assert.equal(written, true);
});
test("the project run list requires an actor, bounds its page and passes only the scoped identity", async () => {
  const calls: unknown[][] = [];
  const page = { schemaVersion: "1.0.0", runs: [], hasMore: false };
  const controller = new AgentRunsController({
    list: async (...args: unknown[]) => {
      calls.push(args);
      return page;
    },
  } as unknown as AgentApi);
  assert.throws(() => controller.list(id, {}));
  const req = {};
  bindActor(req, userId(id));
  for (const limit of ["0", "101", "-1", "2.5", "NaN", "10000000", ""])
    assert.throws(() => controller.list(id, req, limit), /Page size/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await controller.list(id, req), page);
  await controller.list(id, req, "7");
  await controller.list(id, req, undefined, id);
  assert.deepEqual(calls, [
    [id, id, 50, undefined],
    [id, id, 7, undefined],
    [id, id, 50, id],
  ]);
});

test("AgentRun SSE resets before the next event once its session is revoked", async () => {
  const event = (sequence: number) => ({ id, sequence });
  const open = async (events: () => Promise<unknown[]>, live: () => boolean) => {
    const req = { headers: {} };
    bindActor(req, userId(id));
    bindSessionGuard(req, sessionGuard(live));
    const written: string[] = [];
    let reset = 0,
      ended = 0;
    const reply = Object.assign(new EventEmitter(), {
      setHeader() {},
      flushHeaders() {},
      write(chunk: string, callback: () => void) {
        written.push(chunk);
        callback();
        return true;
      },
      end() {
        ended++;
      },
      destroy() {},
      socket: {
        resetAndDestroy() {
          reset++;
        },
      },
    });
    const controller = new AgentRunsController({
      events,
      get: async () => ({}),
    } as unknown as AgentApi);
    await controller.events(id, id, req, reply);
    return { written: written.filter((chunk) => chunk.includes("agent-step")), reset, ended };
  };

  // Signed out while a new event was being read: the event is already in hand.
  let live = true,
    reads = 0;
  const between = await open(
    async () => {
      if (++reads === 2) live = false;
      return [event(reads)];
    },
    () => live,
  );
  assert.equal(between.written.length, 1);
  assert.ok(between.written[0]!.includes(`id: 1.${id}`));
  assert.deepEqual([between.reset, between.ended], [1, 0]);

  // Signed out while a catch-up page is only partly written.
  let checks = 0;
  const midPage = await open(
    async () => [event(1), event(2), event(3)],
    () => ++checks <= 4,
  );
  assert.equal(midPage.written.length, 1);
  assert.deepEqual([midPage.reset, midPage.ended], [1, 0]);
});

test("AgentRun SSE writes nothing when the session ends during the run lookup before the write", async () => {
  const req = { headers: {} };
  bindActor(req, userId(id));
  let live = true;
  bindSessionGuard(
    req,
    sessionGuard(() => live),
  );
  const written: string[] = [];
  let reset = 0;
  const reply = Object.assign(new EventEmitter(), {
    setHeader() {},
    flushHeaders() {},
    write(chunk: string, callback: () => void) {
      written.push(chunk);
      callback();
      return true;
    },
    end() {},
    destroy() {
      reset++;
    },
  });
  const controller = new AgentRunsController({
    events: async () => [{ id, sequence: 1 }],
    get: async () => {
      live = false;
      return {};
    },
  } as unknown as AgentApi);
  await controller.events(id, id, req, reply);
  assert.deepEqual(written, []);
  assert.equal(reset, 1);
});

test("AgentRun SSE resets on a stalled session check, and its late answer writes nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const req = { headers: {} };
  bindActor(req, userId(id));
  let entered!: () => void, answer!: (live: boolean) => void;
  const stalled = new Promise<void>((resolve) => (entered = resolve));
  const lookup = new Promise<boolean>((resolve) => (answer = resolve));
  const guard = sessionGuard(() => lookup);
  let late: Promise<boolean> | undefined;
  bindSessionGuard(req, {
    isLive: async () => true,
    writeWhileLive(write) {
      late = guard.writeWhileLive(write);
      entered();
      return late;
    },
  });
  const written: string[] = [];
  let reset = 0;
  const reply = Object.assign(new EventEmitter(), {
    setHeader() {},
    flushHeaders() {},
    write(chunk: string, callback: () => void) {
      written.push(chunk);
      callback();
      return true;
    },
    end() {},
    destroy() {
      reset++;
    },
  });
  const controller = new AgentRunsController({
    events: async () => [{ id, sequence: 1 }],
    get: async () => ({}),
  } as unknown as AgentApi);
  const streaming = controller.events(id, id, req, reply);
  await stalled;
  t.mock.timers.tick(SSE_AUTHORIZATION_TIMEOUT_MS);
  await streaming;
  assert.equal(reset, 1);
  answer(true);
  await late;
  assert.deepEqual(written, []);
});
