import assert from "node:assert/strict";
import { test } from "node:test";
import { safeReturnTo } from "./auth-validation";

const P = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const M = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";
const T = "018f6b6e-7c3a-7b2b-8d3e-9c0b1a2d3e4f";

test("every workspace route in the grammar is an accepted return target", () => {
  const accepted: [string, string][] = [
    ["/", "/"],
    ["/?view=recent#top", "/?view=recent#top"],
    [`/projects/${P}`, `/projects/${P}`],
    [`/projects/${P}/`, `/projects/${P}/`],
    [`/projects/${P.toUpperCase()}`, `/projects/${P.toUpperCase()}`],
    [`/projects/${P}/editor`, `/projects/${P}/editor`],
    [`/projects/${P}/editor?media=${M}`, `/projects/${P}/editor?media=${M}`],
    [`/projects/${P}/editor?timeline=${T}`, `/projects/${P}/editor?timeline=${T}`],
    [
      `/projects/${P}/editor?media=${M}&timeline=${T}`,
      `/projects/${P}/editor?media=${M}&timeline=${T}`,
    ],
    // Order is canonical (media, timeline); unknown parameters and the fragment are dropped.
    [
      `/projects/${P}/editor?timeline=${T}&utm=x&media=${M}#panel`,
      `/projects/${P}/editor?media=${M}&timeline=${T}`,
    ],
    ["/projects/new", "/projects/new"],
    ["/projects/new?step=2#x", "/projects/new"],
    [`/projects/${P}/runs`, `/projects/${P}/runs`],
    [`/projects/${P}/runs/${M}`, `/projects/${P}/runs/${M}`],
    [`/projects/${P}/fonts`, `/projects/${P}/fonts`],
    [`/projects/${P}/media`, `/projects/${P}/media`],
    [`/projects/${P}/renders/`, `/projects/${P}/renders/`],
    [`/projects/${P}/settings?tab=members`, `/projects/${P}/settings`],
    [`/projects/${P}/media/${M}`, `/projects/${P}/media/${M}`],
    ["/assets", "/assets"],
    ["/fonts", "/fonts"],
    ["/components", "/components"],
    ["/brand-kits", "/brand-kits"],
    ["/account", "/account"],
  ];
  for (const [input, expected] of accepted) assert.equal(safeReturnTo(input), expected, input);
});

test("open redirects, encoding tricks and control characters fall back to the dashboard", () => {
  for (const value of [
    undefined,
    null,
    "",
    "projects",
    "https://evil.example",
    "http://evil.example/projects",
    "//evil.example",
    "///evil.example",
    "//evil.example/projects/" + P,
    "/\\evil.example",
    "\\\\evil.example",
    "/\\/evil.example",
    "/%2f%2fevil.example",
    "/%2F%2Fevil.example",
    "%2f%2fevil.example",
    "/%5cevil.example",
    "/%5C%5Cevil.example",
    "https:%2f%2fevil.example",
    "javascript:alert(1)",
    "/javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "/%0d%0aLocation:%20https://evil.example",
    "/%0devil.example",
    "/%00",
    "/%7f",
    "/\u0000",
    "/\u001f",
    "/\u007f",
    "/ projects",
    "/\tprojects",
    `/projects/${P}\n`,
    "/%zz",
    "/%E0%A4%A",
    "/∕∕evil.example",
    "/／／evil.example",
    `/projects/${P}/../../sign-in`,
    `/projects/${P}/%2e%2e/%2e%2e/auth/logout`,
    `/projects/${P}/editor/../../../auth/logout`,
    "/" + "a".repeat(2048),
    `/projects/${P}?${"x=1&".repeat(600)}`,
  ])
    assert.equal(safeReturnTo(value), "/", String(value));
});

test("routes outside the grammar are rejected, including every demo route", () => {
  for (const value of [
    "/sign-in",
    "/sign-up",
    "/sign-in?returnTo=/projects",
    "/welcome",
    "/auth/logout",
    "/auth/me",
    "/api/projects",
    `/api/projects/${P}`,
    "/health",
    "/ready",
    "/demo",
    "/demo/",
    "/demo/projects/demo_project_podcast_en/editor",
    "/Demo",
    `/projects/demo_project_podcast_en`,
    `/projects/demo_project_podcast_en/editor`,
    `/projects/${P}/editor?media=demo_media_podcast_en_1`,
    `/projects/${P}/editor?timeline=demo_timeline_podcast_en`,
    "/projects/not-an-id",
    "/projects/018f6b6e-7c3a-4b2c-8d3e-9c0b1a2d3e4f", // UUIDv4, not a UUIDv7 identity
    `/projects/${P}x`,
    `/projects/${P}/media/demo_media_podcast_en_1`,
    `/projects/${P}/media/not-an-id`,
    `/projects/${P}/runs/demo_run_podcast_en_1`,
    `/projects/${P}/unknown`,
    "/projects",
    "/projects/new/x",
    "/assets/x",
    "/Assets",
    // Invalid or repeated editor parameters are refused, not silently rewritten.
    `/projects/${P}/editor?media=not-an-id`,
    `/projects/${P}/editor?media=${M}&media=${M}`,
    `/projects/${P}/editor?timeline=`,
    `/projects/${P}/editor?media=https://evil.example`,
  ])
    assert.equal(safeReturnTo(value), "/", value);
});

test("a returned target is always internal and idempotent", () => {
  for (const value of [
    "/",
    `/projects/${P}?tab=media#details`,
    `/projects/${P}/editor?timeline=${T}&media=${M}&x=1`,
    "/projects/new",
    "//evil.example",
  ]) {
    const once = safeReturnTo(value);
    assert.ok(once.startsWith("/") && !once.startsWith("//"), once);
    assert.equal(new URL(once, "https://internal.invalid").origin, "https://internal.invalid");
    assert.equal(safeReturnTo(once), once);
  }
});

test("internal locale prefixes are excluded from auth return targets", () => {
  for (const locale of ["en", "ar"]) {
    assert.equal(safeReturnTo(`/${locale}/projects/${P}/editor?timeline=${T}`), "/");
    assert.equal(safeReturnTo(`/${locale}/projects/new`), "/");
  }
});
