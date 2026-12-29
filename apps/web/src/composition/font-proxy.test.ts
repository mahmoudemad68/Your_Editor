import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { proxyFonts } from "./font-proxy";

const PROJECT = "018f6b6e-7c3a-7000-8000-000000000001";
const FONT = "018f6b6e-7c3a-7000-8000-000000000002";
const prior = process.env.API_BASE_URL;
beforeEach(() => {
  process.env.API_BASE_URL = "http://api.test";
});
afterEach(() => {
  if (prior === undefined) delete process.env.API_BASE_URL;
  else process.env.API_BASE_URL = prior;
});

const request = (method = "GET", body?: unknown) =>
  new Request("http://web.test/", {
    method,
    headers: { cookie: "session=test", "x-editagent-csrf": "1", authorization: "drop me" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const noFetch = async () => {
  throw new Error("Must not fetch");
};

test("the font proxy forwards only the fixed font routes, with the session and the CSRF header", async () => {
  for (const [method, parts, path] of [
    ["GET", [], ""],
    ["GET", [FONT, "file"], `/${FONT}/file`],
    ["GET", ["cairo", "file"], "/cairo/file"],
    ["POST", ["uploads"], "/uploads"],
    ["POST", ["uploads", "complete"], "/uploads/complete"],
    ["GET", ["selection"], "/selection"],
    ["PUT", ["selection"], "/selection"],
  ] as const) {
    const sent = method === "GET" ? undefined : { fonts: [] };
    const response = await proxyFonts(request(method, sent), PROJECT, parts, async (url, init) => {
      assert.equal(String(url), `http://api.test/projects/${PROJECT}/fonts${path}`);
      assert.equal(init?.method, method);
      assert.equal(init?.body, sent && JSON.stringify(sent));
      assert.equal(init?.redirect, "error");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("cookie"), "session=test");
      assert.equal(headers.get("x-editagent-csrf"), "1");
      assert.equal(headers.get("authorization"), null);
      return Response.json({ fonts: [] });
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.deepEqual(await response.json(), { ok: true, data: { fonts: [] } });
  }
});

test("other routes, methods and project ids are refused before a request is made", async () => {
  for (const [method, project, parts] of [
    ["GET", "not-a-project", []],
    ["GET", PROJECT, ["..", "file"]],
    ["GET", PROJECT, ["https://evil.test", "file"]],
    ["GET", PROJECT, [FONT]],
    ["GET", PROJECT, [FONT, "file", "extra"]],
    ["PUT", PROJECT, [FONT, "tags"]],
    ["POST", PROJECT, ["selection"]],
  ] as const) {
    const sent = method === "GET" ? undefined : {};
    const response = await proxyFonts(request(method, sent), project, parts, noFetch);
    assert.equal(response.status, 400, parts.join("/"));
  }
  const large = request("PUT", { fonts: "x".repeat(65 * 1024) });
  assert.equal((await proxyFonts(large, PROJECT, ["selection"], noFetch)).status, 400);
});

test("a refusal keeps its code, and no text of the API reaches the browser", async () => {
  const answer = (status: number, body: unknown, headers = {}) =>
    proxyFonts(request("POST", {}), PROJECT, ["uploads", "complete"], async () =>
      Response.json(body, { status, headers }),
    ).then((response) => response.json());

  assert.deepEqual(
    await answer(422, { code: "compressed_font_unsupported", message: "private detail" }),
    { ok: false, status: 422, code: "compressed_font_unsupported" },
  );
  assert.deepEqual(await answer(503, { message: "private detail" }, { "retry-after": "5" }), {
    ok: false,
    status: 503,
    code: "busy",
    retryAfterSeconds: 5,
  });
  for (const [status, body, code] of [
    [422, { code: "<script>" }, "unavailable"],
    [401, {}, "sign_in"],
    [403, {}, "forbidden"],
    [404, {}, "not_found"],
    [409, {}, "upload_mismatch"],
    [429, {}, "rate_limited"],
    [500, {}, "unavailable"],
    [502, {}, "storage_unavailable"],
  ] as const)
    assert.deepEqual(await answer(status, body), { ok: false, status, code });
});

test("an unreachable API and an answer that is not JSON are the same failure", async () => {
  for (const upstream of [noFetch, async () => new Response("<html>")])
    assert.deepEqual(await (await proxyFonts(request(), PROJECT, [], upstream)).json(), {
      ok: false,
      status: 502,
      code: "unavailable",
    });
});
