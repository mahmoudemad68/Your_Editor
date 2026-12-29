import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";
import { contentSecurityPolicy } from "./content-security-policy";

const NAMES = ["API_BASE_URL", "S3_PUBLIC_ENDPOINT"] as const;
const saved = NAMES.map((name) => process.env[name]);
beforeEach(() => {
  process.env.API_BASE_URL = "http://api.test";
  process.env.S3_PUBLIC_ENDPOINT = "https://storage.test:9443/some/path?x=1";
});
afterEach(() => {
  NAMES.forEach((name, index) => {
    if (saved[index] === undefined) delete process.env[name];
    else process.env[name] = saved[index];
  });
});

test("only this site and the storage origin may serve fonts, and nothing else is ruled", () => {
  assert.equal(
    contentSecurityPolicy("https://storage.test"),
    "font-src 'self' https://storage.test",
  );
  assert.equal(contentSecurityPolicy(undefined), "font-src 'self'");
});

test("every page answer has the policy, with the origin and not the path of the endpoint", () => {
  for (const [path, status] of [
    ["/", 200],
    ["/projects/018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f/fonts", 200],
    ["/missing-page", 404],
    ["/ar/fonts", 307],
  ] as const) {
    const response = proxy(new NextRequest(`http://web.test${path}`));
    assert.equal(response.status, status, path);
    assert.equal(
      response.headers.get("content-security-policy"),
      "font-src 'self' https://storage.test:9443",
      path,
    );
    assert.equal(response.headers.get("cache-control"), "private, no-store", path);
  }
});

test("without a storage endpoint fonts load from this site only", () => {
  delete process.env.S3_PUBLIC_ENDPOINT;
  assert.equal(
    proxy(new NextRequest("http://web.test/")).headers.get("content-security-policy"),
    "font-src 'self'",
  );
});
