import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { browserProjectApi } from "../presentation/browser-project-api";
import { Dashboard } from "../presentation/dashboard";
import { PreferencesProvider } from "../presentation/preferences-provider";
import { sessionClient } from "../presentation/session-client";
import { CORRELATION_HEADER } from "@editagent/shared";
import { GET as list, POST as create } from "../app/api/projects/route";
import { PATCH as rename, DELETE as remove } from "../app/api/projects/[projectId]/route";
import { POST as begin } from "../app/api/projects/[projectId]/uploads/route";
import { POST as complete } from "../app/api/projects/[projectId]/uploads/complete/route";
import { GET as media } from "../app/api/projects/[projectId]/media/[mediaAssetId]/route";

test("every project route forwards cookies, explicit CSRF and correlation; no ambient CSRF synthesis", async (t) => {
  const previous = process.env.API_BASE_URL;
  process.env.API_BASE_URL = "http://api.test";
  t.after(() => {
    if (previous === undefined) delete process.env.API_BASE_URL;
    else process.env.API_BASE_URL = previous;
  });
  const seen: Headers[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return Response.json({ projects: [] });
  });
  const params = Promise.resolve({ projectId: "project", mediaAssetId: "media" });
  const calls = [list, create, rename, remove, begin, complete, media];
  for (const explicit of [true, false]) {
    for (const call of calls) {
      const request = new Request("http://web.test/api/projects", {
        method: "POST",
        headers: {
          cookie: "editagent_access=opaque; editagent_csrf=ambient",
          [CORRELATION_HEADER]: "request-correlation-123",
          "content-type": "application/json",
          ...(explicit ? { "x-editagent-csrf": "explicit" } : {}),
        },
        body: JSON.stringify({
          name: "Edit",
          filename: "reel.mp4",
          mimeType: "video/mp4",
          byteSize: 10,
          sha256: "ab".repeat(32),
        }),
      });
      await call(request, { params });
      const headers = seen.at(-1)!;
      assert.equal(headers.get(CORRELATION_HEADER), "request-correlation-123");
      assert.equal(headers.get("cookie"), "editagent_access=opaque; editagent_csrf=ambient");
      assert.equal(headers.get("x-editagent-csrf"), explicit ? "explicit" : null);
      assert.equal(headers.has("x-user-id"), false);
    }
  }
  assert.equal(seen.length, calls.length * 2);
});

for (const language of ["en", "ar"] as const) {
  test(`upstream Project errors stay private and the dashboard shows safe copy in ${language}`, async (t) => {
    t.after(cleanup);
    const previous = process.env.API_BASE_URL;
    process.env.API_BASE_URL = "http://api.test";
    t.after(() => {
      if (previous === undefined) delete process.env.API_BASE_URL;
      else process.env.API_BASE_URL = previous;
    });
    const marker = "upstream Project diagnostic marker";
    const known = "The Project changed since it was loaded.";
    let upstreamMessage: string | string[] = [marker];
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ message: upstreamMessage, detail: marker, code: marker }, { status: 409 }),
    );
    const bodies: string[] = [];
    t.mock.method(sessionClient, "authenticatedFetch", async (url: string) => {
      const response = await list(new Request(`http://web.test${url}`));
      assert.equal(response.status, 200);
      bodies.push(await response.clone().text());
      return response;
    });
    render(
      createElement(PreferencesProvider, {
        language,
        children: createElement(Dashboard, { api: browserProjectApi }),
      }),
    );
    await screen.findByText(
      language === "ar" ? "لم يكتمل الطلب." : "The request was not completed.",
    );
    assert.doesNotMatch(document.body.textContent ?? "", new RegExp(marker));
    assert.doesNotMatch(bodies[0] ?? "", new RegExp(marker));
    assert.deepEqual(JSON.parse(bodies[0]!), {
      ok: false,
      status: 409,
      code: "PROJECT_REQUEST_FAILED",
      message: "The request was not completed.",
    });

    upstreamMessage = known;
    fireEvent.click(
      screen.getByRole("button", { name: language === "ar" ? "إعادة المحاولة" : "Retry" }),
    );
    await screen.findByText(language === "ar" ? "تغيّر المشروع منذ تحميله." : known);
    assert.doesNotMatch(bodies[1] ?? "", new RegExp(marker));
    assert.deepEqual(JSON.parse(bodies[1]!), {
      ok: false,
      status: 409,
      code: "PROJECT_CONFLICT",
      message: known,
    });
  });
}
