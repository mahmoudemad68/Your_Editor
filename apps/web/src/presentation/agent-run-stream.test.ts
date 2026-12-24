import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRunEvent } from "../agent-run-contract";
import {
  COMPLETED_STREAM,
  RUN_ID,
  RUN_PROJECT,
  runEvent,
  sseFrame,
  UNPLANNED_STREAM,
} from "../agent-run-test-fixture";
import { createAgentRunEventStream } from "./agent-run-stream";
import type { SessionState } from "./session-client";

type Reply = Response | (() => Response | Promise<Response>);

const stream = (body: string) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });

/** Follows one run against scripted responses until the script ends or the stream closes. */
function follow(replies: Reply[], runId = RUN_ID) {
  const cursors: (string | null)[] = [];
  const events: AgentRunEvent[] = [];
  const connections: string[] = [];
  const listeners = new Set<() => void>();
  let state: SessionState = {
    status: "authenticated",
    user: { id: RUN_PROJECT, email: "owner@example.test" },
  };
  let finish = () => undefined as void;
  const exhausted = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const session = {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async authenticatedFetch(_url: RequestInfo | URL, init?: RequestInit) {
      cursors.push(new Headers(init?.headers).get("last-event-id"));
      const reply = replies.shift();
      if (reply) return typeof reply === "function" ? reply() : reply;
      finish();
      return new Promise<Response>(() => undefined);
    },
  };
  const stop = createAgentRunEventStream(session, [0]).subscribe(RUN_PROJECT, runId, {
    event: (event) => {
      events.push(event);
      if (["Completed", "Failed", "Cancelled"].includes(event.state)) finish();
    },
    connection: (connection) => {
      connections.push(connection);
      if (connection === "closed") finish();
    },
  });
  return {
    cursors,
    events,
    connections,
    exhausted,
    stop,
    listeners,
    signOut() {
      state = { status: "unauthenticated" };
      for (const listener of [...listeners]) listener();
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const sequences = (events: readonly AgentRunEvent[]) => events.map((event) => event.sequence);

test("a recorded run arrives in order and the stream stops at its last event", async () => {
  const run = follow([stream(COMPLETED_STREAM.map(sseFrame).join(""))]);
  await run.exhausted;
  await settle();
  assert.deepEqual(run.events, COMPLETED_STREAM);
  assert.deepEqual(run.connections, ["open"]);
  assert.equal(run.cursors.length, 1, "a finished run is not requested again");
  assert.equal(run.listeners.size, 0);
});

test("a dropped stream resumes after the last applied event without repeating steps", async () => {
  const [first, second, third, fourth] = UNPLANNED_STREAM as [
    AgentRunEvent,
    AgentRunEvent,
    AgentRunEvent,
    AgentRunEvent,
  ];
  const run = follow([
    stream(sseFrame(first) + sseFrame(second)),
    () => {
      throw new Error("offline");
    },
    new Response(null, { status: 503 }),
    stream(sseFrame(second) + sseFrame(third) + sseFrame(fourth)),
  ]);
  await run.exhausted;
  assert.deepEqual(sequences(run.events), [1, 2, 3, 4]);
  const cursor = `2.${second.id}`;
  assert.deepEqual(run.cursors, [null, cursor, cursor, cursor]);
  assert.deepEqual(run.connections, [
    "open",
    "reconnecting",
    "reconnecting",
    "reconnecting",
    "open",
  ]);
});

test("frames of another run, event type or shape are ignored", async () => {
  const other = { ...runEvent(1, "Pending", "admitted"), runId: RUN_PROJECT };
  const run = follow([
    stream(
      [
        sseFrame(other),
        "event: agent-step\ndata: {not json}\n\n",
        `event: other\ndata: ${JSON.stringify(UNPLANNED_STREAM[0])}\n\n`,
        `event: agent-step\ndata: ${JSON.stringify({ ...UNPLANNED_STREAM[0], prompt: "x" })}\n\n`,
        ...UNPLANNED_STREAM.map(sseFrame),
      ].join(""),
    ),
  ]);
  await run.exhausted;
  assert.deepEqual(sequences(run.events), [1, 2, 3, 4]);
});

test("lost access and sign-out close the stream for good", async () => {
  for (const status of [400, 401, 403, 404]) {
    const run = follow([new Response(null, { status })]);
    await run.exhausted;
    await settle();
    assert.deepEqual(run.connections, ["closed"]);
    assert.equal(run.cursors.length, 1);
  }
  const open = follow([]);
  await open.exhausted;
  open.signOut();
  assert.deepEqual(open.connections, ["closed"]);
});

test("unsubscribing ends the request and reports nothing more", async () => {
  const run = follow([stream(sseFrame(UNPLANNED_STREAM[0]!))]);
  run.stop();
  await settle();
  assert.deepEqual(run.events, []);
  assert.deepEqual(run.connections, []);
  assert.equal(run.listeners.size, 0);
});
