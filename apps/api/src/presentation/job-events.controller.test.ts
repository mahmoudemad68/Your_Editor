import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { performance } from "node:perf_hooks";
import { Project, projectId, userId, instant, type JobEvent } from "@editagent/domain";
import { InMemoryProjectRepository } from "../application/in-memory-project-repository.js";
import { ProjectJobEvents } from "../application/job-events.js";
import { UnauthorizedException } from "@nestjs/common";
import { sessionGuard } from "../fixtures/session-guard.js";
import { bindActor, bindSessionGuard } from "./actor.js";
import { JobEventsController, SSE_HEARTBEAT_MS } from "./job-events.controller.js";
import { SSE_AUTHORIZATION_TIMEOUT_MS } from "./stream-deadline.js";
import { ProjectNotFoundError } from "../application/project-access.js";

const project = projectId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f");
const actor = userId("018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4a");
const id = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4b";
class Reply extends EventEmitter {
  readonly chunks: string[] = [];
  writable = false;
  ended = false;
  destroyed = false;
  destroyCalls = 0;
  callbacks: Array<(error?: Error | null) => void> = [];
  setHeader(): void {}
  flushHeaders(): void {}
  write(chunk: string, callback: (error?: Error | null) => void): boolean {
    this.chunks.push(chunk);
    if (this.writable) callback();
    else this.callbacks.push(callback);
    return this.writable;
  }
  destroy(): void {
    this.destroyed = true;
    this.destroyCalls++;
  }
  end(): void {
    this.ended = true;
  }
}
async function setup(writable = false, live: () => boolean | Promise<boolean> = () => true) {
  const projects = new InMemoryProjectRepository();
  await projects.save(Project.create(project, "test", actor, instant(1n)), null);
  let receive: (event: JobEvent) => void = () => undefined;
  let count = 0;
  let reset = () => {};
  const events = new ProjectJobEvents(projects, {
    async subscribe(_id, callback, onReset) {
      receive = callback;
      reset = onReset ?? (() => {});
      count++;
      return {
        async close() {
          count--;
        },
      };
    },
    async close() {},
  });
  const controller = new JobEventsController(events);
  const request = {};
  bindActor(request, actor);
  bindSessionGuard(request, sessionGuard(live));
  const response = new Reply();
  response.writable = writable;
  await controller.stream(project, request, response);
  return {
    events,
    response,
    send: (event: JobEvent) => receive(event),
    count: () => count,
    reset: () => reset(),
  };
}
function base(sequence: number) {
  return {
    schemaVersion: 1 as const,
    eventId: `${id}:${sequence}`,
    sequence,
    jobId: id,
    projectId: project,
    jobType: "sample.progress",
    attempt: 1,
    occurredAt: new Date().toISOString(),
  };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("membership revoked during subscriber admission cannot open an authorized SSE stream", async () => {
  const projects = new InMemoryProjectRepository(),
    owner = userId(id);
  const state = Project.create(project, "pending admission", owner, instant(1n)).grantMembership(
    owner,
    actor,
    "editor",
    instant(2n),
  );
  await projects.save(state, null);
  let entered!: () => void,
    resume!: () => void,
    count = 0;
  const pending = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const events = new ProjectJobEvents(projects, {
    async subscribe() {
      entered();
      await gate;
      count++;
      return {
        async close() {
          count--;
        },
      };
    },
    async close() {},
  });
  const controller = new JobEventsController(events),
    response = new Reply(),
    request = {};
  response.writable = true;
  bindActor(request, actor);
  bindSessionGuard(
    request,
    sessionGuard(() => true),
  );
  const opening = controller.stream(project, request, response);
  try {
    await pending;
    await projects.save(state.revokeMembership(owner, actor, instant(3n)), 0n);
    resume();
    await assert.rejects(opening, ProjectNotFoundError);
    assert.equal(count, 0);
    assert.deepEqual(response.chunks, []);
    assert.equal(response.ended, false, "Do not send a 200 before the normal 404 exception filter");
    assert.equal(response.listenerCount("close"), 0);
    assert.equal(response.listenerCount("drain"), 0);
  } finally {
    resume();
    await opening.catch(() => undefined);
    await events.onModuleDestroy();
  }
});

test("Redis continuity reset closes SSE without manufacturing events and releases resources once", async () => {
  const { events, response, reset, count, send } = await setup(true);
  reset();
  reset();
  await tick();
  assert.equal(response.ended, true);
  assert.equal(response.destroyed, false);
  assert.equal(count(), 0);
  assert.equal(response.listenerCount("close"), 0);
  assert.equal(response.listenerCount("drain"), 0);
  send({ ...base(1), kind: "state", status: "Completed" });
  assert.equal(response.chunks.length, 1, "no protected events after reset cleanup");
  await events.onModuleDestroy();
});
test("Redis reset cannot leave a blocked socket behind after clearing its watchdog", async () => {
  const { events, response, reset, count } = await setup(false);
  reset();
  await tick();
  assert.equal(response.destroyCalls, 1);
  assert.equal(response.ended, false);
  assert.equal(count(), 0);
  await events.onModuleDestroy();
});

test("slow SSE preserves latest progress and terminal on drain, with bounded listeners", async () => {
  const { events, response, send, count } = await setup();
  try {
    for (let i = 0; i <= 100; i++)
      send({ ...base(i + 1), kind: "progress", percentage: i, stage: "proxy" });
    send({ ...base(102), kind: "state", status: "Completed" });
    assert.equal(response.chunks.length, 1, "no writes after backpressure");
    response.writable = true;
    response.emit("drain");
    await tick();
    await tick();
    const data = response.chunks.join("");
    assert.ok(data.includes('"percentage":100'));
    assert.ok(data.includes('"status":"Completed"'));
    assert.equal(response.chunks.length, 3);
    response.emit("close");
    await tick();
    assert.equal(count(), 0);
    assert.equal(response.listenerCount("drain"), 0);
    assert.equal(response.listenerCount("close"), 0);
  } finally {
    await events.onModuleDestroy();
  }
});
test("slow SSE disconnects at state buffer limit and application shutdown frees all clients", async () => {
  const { events, response, send, count } = await setup();
  for (let i = 1; i <= 65; i++) send({ ...base(i), kind: "state", status: "Running" });
  await tick();
  assert.equal(response.destroyed, true);
  assert.equal(response.ended, false);
  assert.equal(count(), 0);
  assert.equal(response.listenerCount("drain"), 0);
  await events.onModuleDestroy();
  const another = await setup();
  await another.events.onModuleDestroy();
  await tick();
  assert.equal(another.response.ended, true);
  assert.equal(another.count(), 0);
});

test("blocked deadline destroys once; queued events cannot extend it, and cleanup stops timers/buffers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const { events, response, send, count } = await setup();
  for (let sequence = 1; sequence <= 100; sequence++)
    send({ ...base(sequence), kind: "progress", percentage: 50, stage: "proxy" });
  elapsed = 4900;
  t.mock.timers.tick(4900);
  assert.equal(response.destroyed, false);
  send({ ...base(101), kind: "progress", percentage: 100, stage: "finalizing" });
  elapsed = 5000;
  t.mock.timers.tick(100);
  await tick();
  assert.equal(response.destroyed, true);
  assert.equal(response.destroyCalls, 1);
  assert.equal(response.ended, false);
  assert.equal(count(), 0);
  assert.equal(response.listenerCount("drain"), 0);
  assert.equal(response.listenerCount("close"), 0);
  response.writable = true;
  response.emit("drain");
  response.emit("close");
  send({ ...base(102), kind: "state", status: "Completed" });
  elapsed = 25000;
  t.mock.timers.tick(20000);
  await events.onModuleDestroy();
  assert.equal(response.chunks.length, 1, "pending/heartbeat writes cannot survive cleanup");
  assert.equal(response.destroyCalls, 1);
});

test("backpressure after an expired confirmed-progress deadline aborts immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const { events, response, send } = await setup(true);
  elapsed = 6000;
  response.writable = false;
  send({ ...base(1), kind: "progress", percentage: 50, stage: "proxy" });
  await tick();
  assert.equal(response.destroyed, true, "no fresh five-second grace after stale forward progress");
  assert.equal(response.destroyCalls, 1);
  await events.onModuleDestroy();
});

test("only a completed write or drain confirms writable progress while blocked", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const { events, response, send } = await setup();
  elapsed = 2000;
  t.mock.timers.tick(2000);
  response.callbacks.shift()!();
  elapsed = 3000;
  t.mock.timers.tick(1000);
  send({ ...base(1), kind: "progress", percentage: 50, stage: "proxy" });
  elapsed = 5000;
  t.mock.timers.tick(2000);
  assert.equal(response.destroyed, false, "completed write establishes genuine new progress");
  elapsed = 6999;
  t.mock.timers.tick(1999);
  assert.equal(response.destroyed, false);
  elapsed = 7000;
  t.mock.timers.tick(1);
  assert.equal(
    response.destroyed,
    true,
    "queued report did not move the deadline to eight seconds",
  );
  assert.equal(response.destroyCalls, 1);
  await events.onModuleDestroy();
});

test("a revoked session closes the stream before any further event", async () => {
  let live = true;
  const { events, response, send, count } = await setup(true, () => live);
  await tick();
  send({ ...base(1), kind: "state", status: "Running" });
  await tick();
  await tick();
  assert.equal(response.chunks.length, 2, "connected comment and the event before sign-out");
  live = false;
  send({ ...base(2), kind: "state", status: "Completed" });
  await tick();
  await tick();
  assert.equal(response.chunks.length, 2);
  assert.equal(response.ended, true);
  assert.equal(count(), 0);
  assert.equal(response.listenerCount("close"), 0);
  assert.equal(response.listenerCount("drain"), 0);
  await events.onModuleDestroy();
});

test("an event that replaces the pending head during a check is checked itself", async () => {
  const gates: Array<(live: boolean) => void> = [];
  let gated = false;
  const { events, response, send } = await setup(true, () =>
    gated ? new Promise<boolean>((resolve) => gates.push(resolve)) : true,
  );
  await tick();
  gated = true;
  send({ ...base(1), kind: "progress", percentage: 10, stage: "proxy" });
  await tick();
  assert.equal(gates.length, 1);
  // Published after sign-out, while the check for the earlier event still says live.
  send({ ...base(2), kind: "progress", percentage: 20, stage: "proxy" });
  gates[0]!(true);
  await tick();
  assert.equal(response.chunks.length, 1);
  assert.equal(gates.length, 2);
  gates[1]!(false);
  await tick();
  assert.equal(response.chunks.length, 1, "only the connected comment was written");
  assert.equal(response.ended, true);
  await events.onModuleDestroy();
});

test("an idle stream of a revoked session closes at the next heartbeat", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let live = true;
  const { events, response, count } = await setup(true, () => live);
  await tick();
  t.mock.timers.tick(SSE_HEARTBEAT_MS);
  await tick();
  assert.equal(response.chunks.at(-1), ": heartbeat\n\n");
  live = false;
  t.mock.timers.tick(SSE_HEARTBEAT_MS);
  await tick();
  assert.equal(response.chunks.length, 2);
  assert.equal(response.ended, true);
  assert.equal(count(), 0);
  await events.onModuleDestroy();
});

test("a session revoked before or during subscriber admission gets 401 and no stream", async () => {
  for (const liveChecks of [0, 1]) {
    let checks = 0;
    await assert.rejects(
      setup(true, () => ++checks <= liveChecks),
      UnauthorizedException,
    );
    assert.equal(checks, liveChecks + 1);
  }
});

test("an idle stream closes within 15 s of sign-out although the session lookup stalls", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let stalled = false;
  const { events, response, count } = await setup(true, () =>
    stalled ? new Promise<boolean>(() => undefined) : true,
  );
  await tick();
  t.mock.timers.tick(SSE_HEARTBEAT_MS);
  await tick();
  assert.equal(response.chunks.length, 2, "connected comment and one heartbeat");
  // Worst case: signed out right after a check that still saw the session.
  stalled = true;
  t.mock.timers.tick(SSE_HEARTBEAT_MS);
  await tick();
  assert.equal(response.ended, false);
  t.mock.timers.tick(SSE_AUTHORIZATION_TIMEOUT_MS);
  await tick();
  assert.equal(response.ended, true);
  assert.equal(response.chunks.length, 2);
  assert.equal(count(), 0);
  // The admission check may itself take one timeout before the first interval starts.
  assert.ok(SSE_HEARTBEAT_MS + 2 * SSE_AUTHORIZATION_TIMEOUT_MS < 15_000);
  await events.onModuleDestroy();
});

test("a stalled event check closes the stream, and its late answer writes nothing", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let answer: ((live: boolean) => void) | undefined;
  let stalled = false;
  const { events, response, send, count } = await setup(true, () =>
    stalled ? new Promise<boolean>((resolve) => (answer = resolve)) : true,
  );
  await tick();
  stalled = true;
  send({ ...base(1), kind: "state", status: "Running" });
  await tick();
  assert.ok(answer);
  t.mock.timers.tick(SSE_AUTHORIZATION_TIMEOUT_MS);
  await tick();
  assert.equal(response.ended, true);
  answer(true);
  await tick();
  assert.equal(response.chunks.length, 1, "only the connected comment was written");
  assert.equal(count(), 0);
  await events.onModuleDestroy();
});

test("a blocked stream of a revoked session is reset at the heartbeat, not left draining", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let live = true;
  const { events, response, count } = await setup(false, () => live);
  live = false;
  t.mock.timers.tick(SSE_HEARTBEAT_MS);
  await tick();
  assert.equal(response.destroyCalls, 1);
  assert.equal(response.ended, false);
  assert.equal(count(), 0);
  await events.onModuleDestroy();
});
