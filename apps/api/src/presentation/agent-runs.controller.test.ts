import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { userId } from "@editagent/domain";
import type { AgentApi } from "@editagent/agent-core";
import { AgentRunsController } from "./agent-runs.controller.js";
import { bindActor, bindSessionCheck } from "./actor.js";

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
    bindSessionCheck(req, async () => true);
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
  bindSessionCheck(req, async () => true);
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
  assert.deepEqual(calls, [
    [id, id, 50],
    [id, id, 7],
  ]);
});
