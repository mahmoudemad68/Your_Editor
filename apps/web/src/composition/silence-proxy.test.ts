import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { proxyEditor } from "./editor-proxy";

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001",
  ID = "018f6b6e-7c3a-7000-8000-000000000002",
  CLIP = "018f6b6e-7c3a-7000-8000-000000000003",
  COMMAND = "018f6b6e-7c3a-7000-8000-000000000009";
const API = `http://api.test/projects/${PROJECT}/timelines/${ID}/silence-removals`;
const A = "a".repeat(64),
  B = "b".repeat(64),
  C = "c".repeat(64);
const prior = process.env.API_BASE_URL;
beforeEach(() => {
  process.env.API_BASE_URL = "http://api.test";
});
afterEach(() => {
  if (prior === undefined) delete process.env.API_BASE_URL;
  else process.env.API_BASE_URL = prior;
});

const span = { startUs: "2120000", endUs: "3880000" };
const proposal = {
  mode: "creator-reviewed",
  timelineId: ID,
  clipId: CLIP,
  stateSha256: A,
  analysisSha256: B,
  paddingUs: "100000",
  cuts: [{ id: C, timeline: span, source: span, silence: span, loudestRmsDbfs: -70.5 }],
  remaining: 0,
};
const confirmation = {
  requestId: COMMAND,
  stateSha256: A,
  analysisSha256: B,
  clipId: CLIP,
  paddingUs: "100000",
  confirmedIds: [C],
};
const get = (query = "") => new Request(`http://web.test/${query}`);
const post = (body: object) =>
  new Request("http://web.test/", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: "synthetic-session",
      "x-editagent-csrf": "synthetic-csrf",
      authorization: "Bearer not-forwarded",
    },
    body: JSON.stringify(body),
  });
const unreachable = async () => {
  throw new Error("Must not fetch");
};
const answer =
  (body: unknown, status = 200) =>
  async () =>
    Response.json(body, { status });
const silences = (request: Request, rest: string[], fetchImpl: typeof fetch) =>
  proxyEditor(request, PROJECT, [ID, "silence-removals", ...rest], fetchImpl);

test("the four silence routes reach only their fixed API paths with session and CSRF", async () => {
  const seen: { url: string; method: string | undefined; headers: Headers; body: unknown }[] = [];
  const api = (body: unknown) => async (url: unknown, init?: RequestInit) => {
    seen.push({
      url: String(url),
      method: init?.method,
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(body);
  };
  const saved = { timeline: { id: ID, projectId: PROJECT }, stateSha256: B };
  const applied = { ...saved, commandId: COMMAND, cutCount: 1, removedUs: "1760000" };
  const receipt = {
    id: COMMAND,
    status: "committed",
    createdAt: "2026-12-24T10:00:00.000Z",
    cutCount: 1,
    removedUs: "1760000",
    undoable: true,
  };

  const proposed = await silences(
    get(`?clipId=${CLIP}&paddingUs=250000`),
    ["proposal"],
    api({ ...proposal, internal: "private" }),
  );
  assert.deepEqual(await proposed.json(), { ok: true, data: proposal });
  const listed = await silences(get(), [], api([{ ...receipt, confirmedIds: [C], actorId: ID }]));
  assert.deepEqual(await listed.json(), { ok: true, data: [receipt] });
  const confirmed = await silences(post(confirmation), [], api({ ...applied, actorId: ID }));
  assert.deepEqual(await confirmed.json(), { ok: true, data: applied });
  const undone = await silences(
    post({ stateSha256: B }),
    [COMMAND, "undo"],
    api({ ...saved, actorId: ID }),
  );
  assert.deepEqual(await undone.json(), { ok: true, data: saved });

  assert.deepEqual(
    seen.map(({ url, method }) => [method, url]),
    [
      ["GET", `${API}/proposal?clipId=${CLIP}&paddingUs=250000`],
      ["GET", API],
      ["POST", API],
      ["POST", `${API}/${COMMAND}/undo`],
    ],
  );
  assert.deepEqual(seen[2]!.body, confirmation);
  for (const { headers } of seen.slice(2)) {
    assert.equal(headers.get("cookie"), "synthetic-session");
    assert.equal(headers.get("x-editagent-csrf"), "synthetic-csrf");
    assert.equal(headers.get("authorization"), null);
  }
});

test("a confirmation of 100 cuts fits the body limit", async () => {
  const confirmedIds = Array.from({ length: 100 }, (_, index) =>
    index.toString(16).padStart(64, "0"),
  );
  let sent = 0;
  await silences(post({ ...confirmation, confirmedIds }), [], async (_url, init) => {
    sent = (JSON.parse(String(init?.body)) as typeof confirmation).confirmedIds.length;
    return Response.json({}, { status: 409 });
  });
  assert.equal(sent, 100);
});

test("a full history with every confirmed ID still passes and drops the IDs", async () => {
  const confirmedIds = Array.from({ length: 100 }, () => C);
  const rows = Array.from({ length: 100 }, () => ({
    id: COMMAND,
    status: "undone",
    createdAt: "2026-12-24T10:00:00.000Z",
    confirmedIds,
    cutCount: 100,
    removedUs: "1",
    undoable: false,
  }));
  assert.ok(JSON.stringify(rows).length > 524_288);
  const response = await silences(get(), [], answer(rows));
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /confirmedIds/);
});

test("other methods, paths and queries are refused before the API", async () => {
  const refused: [Request, string[]][] = [
    [get(), ["proposal"]],
    [get("?clipId=../../x"), ["proposal"]],
    [get(`?clipId=${CLIP}&paddingUs=-1`), ["proposal"]],
    [get(`?clipId=${CLIP}&paddingUs=1e5`), ["proposal"]],
    [get(`?clipId=${CLIP}&startUs=0`), ["proposal"]],
    [get(`?clipId=${CLIP}&clipId=${ID}`), ["proposal"]],
    [post({}), ["proposal"]],
    [get(), [COMMAND, "undo"]],
    [post({ stateSha256: A }), ["../x", "undo"]],
    [post({ stateSha256: A }), [COMMAND, "redo"]],
    [post({ stateSha256: A }), [COMMAND]],
  ];
  for (const [request, rest] of refused)
    assert.equal((await silences(request, rest, unreachable)).status, 400, rest.join("/"));
});

test("a 409 passes on only a known code", async () => {
  const conflict = { ok: false, status: 409, message: "EDITOR_CONFLICT" };
  for (const code of [
    "stale_proposal",
    "request_reused",
    "analysis_unavailable",
    "silence_not_measured",
    "transcript_unavailable",
    "not_undoable",
  ]) {
    const response = await silences(
      post(confirmation),
      [],
      answer({ statusCode: 409, code, message: "private detail" }, 409),
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { ...conflict, code });
  }
  for (const body of [
    JSON.stringify({ statusCode: 409, message: "private detail" }),
    JSON.stringify({ code: "private detail" }),
    JSON.stringify({ code: ["stale_proposal"] }),
    JSON.stringify({ code: "stale_proposal", message: "x".repeat(5000) }),
    "null",
    "not json",
  ]) {
    const response = await silences(
      post({ stateSha256: A }),
      [COMMAND, "undo"],
      async () => new Response(body, { status: 409 }),
    );
    assert.deepEqual(await response.json(), conflict, body.slice(0, 40));
  }
  const trim = await proxyEditor(
    post({ stateSha256: A }),
    PROJECT,
    [ID, "trim"],
    answer({ code: "stale_proposal" }, 409),
  );
  assert.deepEqual(await trim.json(), conflict, "other routes keep their answer");
});

test("an unavailable service is not described as a rendering problem", async () => {
  const response = await silences(get(), [], answer({}, 503));
  assert.deepEqual(await response.json(), {
    ok: false,
    status: 503,
    message: "EDITOR_REQUEST_FAILED",
  });
});

test("answers with a wrong identity or shape are refused", async () => {
  const cut = proposal.cuts[0]!;
  for (const body of [
    { ...proposal, timelineId: PROJECT },
    { ...proposal, clipId: ID },
    { ...proposal, mode: "automatic" },
    { ...proposal, remaining: -1 },
    { ...proposal, cuts: Array.from({ length: 101 }, () => cut) },
    { ...proposal, cuts: [{ ...cut, id: "1" }] },
    { ...proposal, cuts: [{ ...cut, timeline: { startUs: "5", endUs: "5" } }] },
    { ...proposal, cuts: [{ ...cut, timeline: { startUs: 0.5, endUs: "5" } }] },
    { ...proposal, cuts: [{ ...cut, loudestRmsDbfs: "-70" }] },
  ])
    assert.equal(
      (await silences(get(`?clipId=${CLIP}`), ["proposal"], answer(body))).status,
      502,
      JSON.stringify(body).slice(0, 80),
    );
  for (const body of [{}, [{ id: COMMAND }], [{ id: "x", status: "committed" }]])
    assert.equal((await silences(get(), [], answer(body))).status, 502);
  for (const body of [
    { timeline: { id: PROJECT, projectId: PROJECT }, stateSha256: A },
    { timeline: { id: ID, projectId: PROJECT }, stateSha256: A },
    { timeline: { id: ID, projectId: PROJECT }, stateSha256: A, commandId: "x", cutCount: 1 },
  ])
    assert.equal((await silences(post(confirmation), [], answer(body))).status, 502);
});
