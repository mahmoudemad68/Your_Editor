import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { agentRun, RUN_ID, RUN_PROJECT, RUN_TIMELINE } from "../agent-run-test-fixture";
import { jobStreamRegistry } from "../infrastructure/job-stream-lifecycle";
import { browserAgentRunApi } from "../presentation/agent-run-api";
import { proxyAgentRun, proxyAgentRunEvents, proxyAgentRuns } from "./agent-run-proxy";

const oldBase = process.env.API_BASE_URL;
beforeEach(() => {
  process.env.API_BASE_URL = "http://api.test";
});
afterEach(() => {
  if (oldBase === undefined) delete process.env.API_BASE_URL;
  else process.env.API_BASE_URL = oldBase;
});

const OTHER = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3eff";
const KEY = "run-key-0123456789";

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://web.test/api/ignored", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const get = (headers: Record<string, string> = {}) =>
  new Request("http://web.test/api/ignored?url=http://evil.test", { headers });

/** Upstream double that records each call and answers with one body. */
function upstream(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json(body, { status });
  };
  return { calls, fetchImpl };
}

test("run routes call fixed upstream paths and forward only the session headers", async () => {
  const run = agentRun();
  const cookie = {
    cookie: "editagent_access=secret",
    "x-editagent-csrf": "csrf",
    "x-forwarded-host": "evil.test",
  };
  const list = upstream({ schemaVersion: "1.0.0", runs: [run], hasMore: false });
  const start = upstream(run);
  const read = upstream(run);
  const cancel = upstream(agentRun({ state: "Cancelled", stopReason: "CANCELLED" }));
  const responses = [
    await proxyAgentRuns(get(cookie), RUN_PROJECT, list.fetchImpl),
    await proxyAgentRuns(post({ idempotencyKey: KEY }, cookie), RUN_PROJECT, start.fetchImpl),
    await proxyAgentRun(get(cookie), RUN_PROJECT, RUN_ID, read.fetchImpl),
    await proxyAgentRun(post({ force: true }, cookie), RUN_PROJECT, RUN_ID, cancel.fetchImpl),
  ];
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    assert.equal(((await response.json()) as { ok: boolean }).ok, true);
  }
  assert.deepEqual(
    [list, start, read, cancel].map(({ calls }) => [
      calls[0]!.init?.method,
      new URL(calls[0]!.url).pathname.replace(/^\/v1/, ""),
      calls[0]!.init?.body,
    ]),
    [
      ["GET", `/projects/${RUN_PROJECT}/agent-runs`, undefined],
      ["POST", `/projects/${RUN_PROJECT}/agent-runs`, JSON.stringify({ idempotencyKey: KEY })],
      ["GET", `/projects/${RUN_PROJECT}/agent-runs/${RUN_ID}`, undefined],
      // A browser body is never passed to the cancel command.
      ["POST", `/projects/${RUN_PROJECT}/agent-runs/${RUN_ID}/cancel`, "{}"],
    ],
  );
  for (const { calls } of [list, start, read, cancel]) {
    const sent = new Headers(calls[0]!.init?.headers);
    assert.equal(sent.get("cookie"), "editagent_access=secret");
    assert.equal(sent.get("x-editagent-csrf"), "csrf");
    assert.equal(sent.get("x-forwarded-host"), null);
    assert.doesNotMatch(calls[0]!.url, /evil/);
  }
});

test("older runs are read before a valid run, and no other query reaches the API", async () => {
  const list = upstream({ schemaVersion: "1.0.0", runs: [], hasMore: false });
  const page = (query: string) =>
    proxyAgentRuns(
      new Request(`http://web.test/api/ignored?${query}`),
      RUN_PROJECT,
      list.fetchImpl,
    );
  assert.equal((await page(`before=${RUN_ID}&limit=100&actor=evil`)).status, 200);
  const { pathname, search } = new URL(list.calls[0]!.url);
  assert.ok(pathname.endsWith(`/projects/${RUN_PROJECT}/agent-runs`));
  assert.equal(search, `?before=${RUN_ID}`);
  for (const before of ["", "demo_run_1", `${RUN_ID}%26limit=1`, RUN_ID.toUpperCase()])
    assert.equal((await page(`before=${before}`)).status, 400);
  assert.equal(list.calls.length, 1);
});

test("a start admits a key with an optional saved timeline and nothing else", async () => {
  const sha = "a".repeat(64);
  const accepted = upstream(agentRun());
  const bound = { idempotencyKey: KEY, timelineId: RUN_TIMELINE, stateSha256: sha };
  assert.equal((await proxyAgentRuns(post(bound), RUN_PROJECT, accepted.fetchImpl)).status, 200);
  assert.equal(accepted.calls[0]!.init?.body, JSON.stringify(bound));
  const targeted = { ...bound, targetPlatform: "tiktok", targetDurationUs: "45000000" };
  assert.equal((await proxyAgentRuns(post(targeted), RUN_PROJECT, accepted.fetchImpl)).status, 200);
  assert.equal(accepted.calls[1]!.init?.body, JSON.stringify(targeted));
  const musical = { ...targeted, targetMusicMood: "calm" };
  assert.equal((await proxyAgentRuns(post(musical), RUN_PROJECT, accepted.fetchImpl)).status, 200);
  assert.equal(accepted.calls[2]!.init?.body, JSON.stringify(musical));
  const covered = { ...targeted, targetBroll: true };
  assert.equal((await proxyAgentRuns(post(covered), RUN_PROJECT, accepted.fetchImpl)).status, 200);
  assert.equal(accepted.calls[3]!.init?.body, JSON.stringify(covered));
  // QA-413-3: the explicit off value is the same as no field, with and without a target.
  for (const body of [targeted, bound, { idempotencyKey: KEY }]) {
    const off = post({ ...body, targetBroll: false });
    assert.equal((await proxyAgentRuns(off, RUN_PROJECT, accepted.fetchImpl)).status, 200);
    assert.equal(accepted.calls.at(-1)!.init?.body, JSON.stringify(body));
  }

  const refused = upstream(agentRun());
  const bodies: unknown[] = [
    { idempotencyKey: KEY, prompt: "Make a Reel" },
    { idempotencyKey: "short" },
    { idempotencyKey: KEY, timelineId: RUN_TIMELINE },
    { idempotencyKey: KEY, stateSha256: sha },
    { idempotencyKey: KEY, timelineId: "../admin", stateSha256: sha },
    // Half a target, a target without a timeline, and values that are no target.
    { ...bound, targetPlatform: "tiktok" },
    { ...bound, targetDurationUs: "45000000" },
    { idempotencyKey: KEY, targetPlatform: "tiktok", targetDurationUs: "45000000" },
    { ...targeted, targetPlatform: "../admin" },
    { ...targeted, targetPlatform: null },
    { ...targeted, targetDurationUs: 45_000_000 },
    { ...targeted, targetDurationUs: "45500000" },
    { ...targeted, targetDurationUs: "3601000000" },
    { ...targeted, targetMode: "exact" },
    { ...targeted, targetMusicMood: null },
    { ...targeted, targetMusicMood: "ignore the license rules" },
    { ...bound, targetMusicMood: "calm" },
    { ...targeted, targetBroll: "true" },
    { ...targeted, targetBroll: null },
    { ...bound, targetBroll: true },
    [],
    "null",
    "{",
    { idempotencyKey: KEY, padding: "x".repeat(2000) },
  ];
  for (const body of bodies) {
    const response = await proxyAgentRuns(post(body), RUN_PROJECT, refused.fetchImpl);
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { message: string }).message, "AGENT_RUN_INVALID");
  }
  const form = post({ idempotencyKey: KEY }, { "content-type": "text/plain" });
  assert.equal((await proxyAgentRuns(form, RUN_PROJECT, refused.fetchImpl)).status, 400);
  assert.equal(refused.calls.length, 0);
});

test("invalid identifiers never reach the API", async () => {
  const { calls, fetchImpl } = upstream(agentRun());
  for (const id of ["demo_project", "https://evil", "..", RUN_PROJECT.toUpperCase()]) {
    assert.equal((await proxyAgentRuns(get(), id, fetchImpl)).status, 400);
    assert.equal((await proxyAgentRun(get(), RUN_PROJECT, id, fetchImpl)).status, 400);
    assert.equal((await proxyAgentRunEvents(get(), id, RUN_ID, fetchImpl)).status, 400);
  }
  const cursor = get({ "last-event-id": "1 evil" });
  assert.equal((await proxyAgentRunEvents(cursor, RUN_PROJECT, RUN_ID, fetchImpl)).status, 400);
  assert.equal(calls.length, 0);
});

test("upstream failures keep their status and hide the upstream message", async () => {
  for (const [status, message] of [
    [400, "AGENT_RUN_INVALID"],
    [401, "AGENT_RUN_ACCESS"],
    [403, "AGENT_RUN_ROLE"],
    [404, "AGENT_RUN_ACCESS"],
    [409, "AGENT_RUN_CONFLICT"],
    [503, "AGENT_RUN_REQUEST_FAILED"],
  ] as const) {
    const { fetchImpl } = upstream({ message: "SELECT secret" }, status);
    const response = await proxyAgentRun(get(), RUN_PROJECT, RUN_ID, fetchImpl);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { ok: false, status, message });
  }
  const offline = await proxyAgentRun(get(), RUN_PROJECT, RUN_ID, async () => {
    throw new Error("connect ECONNREFUSED 10.0.0.1");
  });
  assert.equal(offline.status, 502);
  assert.doesNotMatch(await offline.text(), /ECONNREFUSED/);
});

test("a response for another project or run, or of another shape, is not shown", async () => {
  const cases = [
    () => proxyAgentRun(get(), RUN_PROJECT, RUN_ID, upstream(agentRun({ id: OTHER })).fetchImpl),
    () =>
      proxyAgentRun(get(), RUN_PROJECT, RUN_ID, upstream(agentRun({ projectId: OTHER })).fetchImpl),
    () =>
      proxyAgentRun(get(), RUN_PROJECT, RUN_ID, upstream({ ...agentRun(), secret: "x" }).fetchImpl),
    () =>
      proxyAgentRuns(
        get(),
        RUN_PROJECT,
        upstream({
          schemaVersion: "1.0.0",
          runs: [agentRun({ projectId: OTHER })],
          hasMore: false,
        }).fetchImpl,
      ),
  ];
  for (const send of cases) assert.equal((await send()).status, 502);
});

test("the event stream forwards a valid cursor, streams bytes and releases its slot", async () => {
  let sent: Headers | undefined;
  let url = "";
  const cursor = `3.${RUN_ID}`;
  const response = await proxyAgentRunEvents(
    get({ "last-event-id": cursor }),
    RUN_PROJECT,
    RUN_ID,
    async (input, init) => {
      url = String(input);
      sent = new Headers(init?.headers);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": early\n\n"));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  assert.ok(url.endsWith(`/projects/${RUN_PROJECT}/agent-runs/${RUN_ID}/events`));
  assert.equal(sent?.get("last-event-id"), cursor);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const reader = response.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), ": early\n\n");
  await reader.cancel();
  assert.equal(jobStreamRegistry.count, 0);
});

test("the browser sends the target of a run in the two fields that the proxy admits", async () => {
  const bodies: string[] = [],
    original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    bodies.push(String(init?.body));
    return Response.json({ ok: true, data: agentRun() });
  };
  try {
    const source = { timelineId: RUN_TIMELINE, stateSha256: "a".repeat(64) },
      target = { platform: "tiktok", durationUs: "45000000" };
    await browserAgentRunApi.start(RUN_PROJECT, { idempotencyKey: KEY, source });
    await browserAgentRunApi.start(RUN_PROJECT, {
      idempotencyKey: KEY,
      source: { ...source, target },
    });
    await browserAgentRunApi.start(RUN_PROJECT, {
      idempotencyKey: KEY,
      source: { ...source, target: { ...target, musicMood: "calm", broll: true } },
    });
    const { calls, fetchImpl } = upstream(agentRun());
    for (const body of bodies)
      assert.equal(
        (await proxyAgentRuns(post(JSON.parse(body)), RUN_PROJECT, fetchImpl)).status,
        200,
      );
    assert.deepEqual(
      calls.map((call) => JSON.parse(String(call.init?.body)) as unknown),
      [
        { idempotencyKey: KEY, ...source },
        {
          idempotencyKey: KEY,
          ...source,
          targetPlatform: "tiktok",
          targetDurationUs: "45000000",
        },
        {
          idempotencyKey: KEY,
          ...source,
          targetPlatform: "tiktok",
          targetDurationUs: "45000000",
          targetMusicMood: "calm",
          targetBroll: true,
        },
      ],
    );
  } finally {
    globalThis.fetch = original;
  }
});
