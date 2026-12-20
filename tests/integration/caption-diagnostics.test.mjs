import assert from "node:assert/strict";
import test from "node:test";
import {
  captionFailedRequest,
  captionFailureCategory,
  captionPagePath,
  sanitizeCaptionDiagnostics,
} from "../../tools/render/caption-diagnostics.mjs";

const origin = "http://127.0.0.1:3000";
const project = "0194fc15-9938-7dba-9894-d84373526789";
const timeline = "0194fc15-9938-7dba-9894-d84373526790";
const editorPath = `/projects/${project}/editor`;
const editorRoute = `/api/projects/${project}/editor/${timeline}`;

test("caption diagnostics keep only allowlisted steps, categories and path templates", () => {
  const raw = "private caption text from a Playwright error";
  const pageUrl = `${origin}${editorPath}?media=${timeline}&token=fake#private-fragment`;
  const requestUrl = `${origin}${editorRoute}?secret=fake`;

  assert.deepEqual(
    sanitizeCaptionDiagnostics({
      lastStartedStep: "snapshot-check",
      failedStep: raw,
      failureCategory: raw,
      ...captionFailedRequest(requestUrl, origin, 503),
      pagePath: captionPagePath(pageUrl, origin),
      message: raw,
      headers: { authorization: raw },
      body: raw,
    }),
    {
      lastStartedStep: "snapshot-check",
      failedStep: "other",
      failureCategory: "other",
      httpStatus: 503,
      requestRoute: "/api/projects/:id/editor/:id",
      pagePath: "/projects/:id/editor",
    },
  );

  assert.deepEqual(
    sanitizeCaptionDiagnostics({
      lastStartedStep: "constructor",
      failedStep: "__proto__",
      failureCategory: "http-status-5xx",
      httpStatus: "503",
      requestRoute: requestUrl,
      pagePath: pageUrl,
    }),
    {
      lastStartedStep: "other",
      failedStep: "other",
      failureCategory: "http-status-5xx",
      httpStatus: "other",
      requestRoute: "other",
      pagePath: "other",
    },
  );
});

test("only failed same-origin requests supply a status and route", () => {
  assert.equal(captionFailedRequest(`https://example.test${editorRoute}`, origin, 404), undefined);
  assert.equal(captionFailedRequest(editorRoute, origin, 200), undefined);
  assert.equal(captionFailedRequest(editorRoute, origin, 404.5), undefined);
  assert.deepEqual(captionFailedRequest(editorRoute, origin), {
    httpStatus: "other",
    requestRoute: "/api/projects/:id/editor/:id",
  });
  assert.deepEqual(captionFailedRequest(`${editorRoute}/private-content`, origin, 404), {
    httpStatus: 404,
    requestRoute: "other",
  });
  assert.equal(captionPagePath(`https://example.test${editorPath}`, origin), "other");
  assert.equal(captionPagePath("about:blank", origin), "other");
});

test("caption failure categories use fixed tokens for Playwright and HTTP failures", () => {
  const categories = [
    [new Error("locator.click: Error: strict mode violation: private DOM"), "locator-ambiguous"],
    [
      new Error("expect(locator).toBeVisible() failed\nError: element(s) not found"),
      "locator-not-found",
    ],
    [new Error("expect(received).toBe(expected) // Object.is equality"), "assertion-mismatch"],
    [new Error("page.reload: net::ERR_CONNECTION_REFUSED at a private URL"), "navigation"],
    [Object.assign(new Error("private URL"), { name: "TimeoutError" }), "timeout"],
    [new Error("private caption text"), "other"],
  ];
  for (const [error, category] of categories)
    assert.equal(captionFailureCategory(error, undefined, false), category);

  assert.equal(captionFailureCategory(new Error("private DOM"), undefined, true), "page-error");
  assert.equal(
    captionFailureCategory(new Error("expect(received).toBe(expected)"), 409, false),
    "http-status-4xx",
  );
  assert.equal(
    captionFailureCategory(new Error("expect(received).toBe(expected)"), 503, false),
    "http-status-5xx",
  );
});
