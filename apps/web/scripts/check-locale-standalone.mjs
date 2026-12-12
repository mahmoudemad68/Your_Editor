import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import { cp, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { computeCacheBustingSearchParam } from "next/dist/shared/lib/router/utils/cache-busting-search-param.js";

const { AbortSignal, Headers, fetch } = globalThis;
assert(process.env.API_BASE_URL, "Set API_BASE_URL before running the standalone locale checks.");

const directory = fileURLToPath(new URL("../.next/standalone/apps/web/", import.meta.url));
const staticDir = resolve(directory, ".next/static");
await cp(new URL("../.next/static/", import.meta.url), staticDir, { recursive: true });
const entries = await readdir(resolve(staticDir, "chunks"));
const asset = `/_next/static/chunks/${entries.find((name) => name.endsWith(".js"))}`;
let failures = 0;

async function withStandalone(hostname, inspect) {
  const listener = createServer().listen(0, hostname);
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((done) => listener.close(done));
  const child = spawn(process.execPath, [resolve(directory, "server.js")], {
    env: { ...process.env, HOSTNAME: hostname, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const closed = once(child, "exit");
  try {
    await Promise.race([
      new Promise((ready) => {
        child.stdout.on("data", (data) => {
          if (String(data).includes("Ready in")) ready();
        });
      }),
      closed.then(([code]) => {
        throw new Error(`Standalone exited before ready (${code})`);
      }),
    ]);
    const host = hostname === "localhost" ? hostname : "127.0.0.1";
    await inspect(new URL(`http://${host}:${port}/`));
  } finally {
    child.kill("SIGTERM");
    await closed;
  }
}

async function check(label, operation) {
  try {
    await operation();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${label}: ${error.message}`);
  }
}

async function request(origin, path, cookie = undefined, kind = "document") {
  const url = new URL(path, origin);
  const headers = new Headers(cookie ? { Cookie: cookie } : undefined);
  if (kind !== "document") {
    headers.set("RSC", "1");
    if (kind === "prefetch") {
      headers.set("Next-Router-Prefetch", "1");
      headers.set("Next-Router-Segment-Prefetch", "/_tree");
    }
    const hash = await computeCacheBustingSearchParam(
      headers.get("Next-Router-Prefetch") ?? undefined,
      headers.get("Next-Router-Segment-Prefetch") ?? undefined,
      undefined,
      undefined,
    );
    url.searchParams.set("_rsc", hash);
  }
  return fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(10_000) });
}

function pageHeaders(response) {
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const vary = response.headers.get("vary")?.toLowerCase().split(/,\s*/) ?? [];
  for (const value of [
    "rsc",
    "next-router-state-tree",
    "next-router-prefetch",
    "next-router-segment-prefetch",
  ])
    assert.ok(vary.includes(value), `Vary is missing ${value}`);
}

async function documentLocale(response, locale, status = 200) {
  assert.equal(response.status, status);
  pageHeaders(response);
  const body = await response.text();
  const direction = locale === "ar" ? "rtl" : "ltr";
  const html = body.match(/<html\b[^>]*>/)?.[0] ?? "";
  assert.match(html, new RegExp(`lang="${locale}"`), html);
  assert.match(html, new RegExp(`dir="${direction}"`), html);
  assert.doesNotMatch(html, /__next_error__/);
  return body;
}

async function frameworkFlight(origin, path, locale, kind) {
  const response = await request(origin, path, `editagent_locale=${locale}`, kind);
  assert.equal(response.status, 200);
  pageHeaders(response);
  assert.match(response.headers.get("content-type"), /text\/x-component/);
  assert.equal(response.headers.get("location"), null);
  assert.equal(
    response.headers.get("x-nextjs-rewritten-path"),
    `/${locale}${new URL(path, origin).pathname}`,
  );
  await response.body?.cancel();
}

for (const hostname of ["0.0.0.0", "localhost", "127.0.0.1"]) {
  await withStandalone(hostname, async (origin) => {
    for (const prefix of ["ar", "en", "%61r"]) {
      await check(`${hostname} direct /${prefix}/sign-in drops only the prefix`, async () => {
        const cookie = "editagent_locale=ar";
        const initial = await request(
          origin,
          `/${prefix}/sign-in?returnTo=%2Fprojects%2Fnew`,
          cookie,
        );
        assert.equal(initial.status, 307);
        const destination = new URL(initial.headers.get("location"), origin);
        assert.equal(
          destination.pathname + destination.search,
          "/sign-in?returnTo=%2Fprojects%2Fnew",
        );
        await initial.body?.cancel();
        await documentLocale(await request(origin, destination, cookie), "ar");
      });
    }
    for (const locale of ["ar", "en", "ar"]) {
      const cookie = `editagent_locale=${locale}`;
      await check(`${hostname} ${locale} sign-in document`, async () => {
        const body = await documentLocale(await request(origin, "/sign-in", cookie), locale);
        assert.match(body, locale === "ar" ? /تسجيل الدخول/ : /Sign in/);
      });
      for (const kind of ["rsc", "prefetch"]) {
        await check(`${hostname} ${locale} sign-in ${kind}`, () =>
          frameworkFlight(origin, "/sign-in?keep=1", locale, kind),
        );
      }
    }
    if (hostname !== "0.0.0.0") return;
    for (const [label, cookie] of [
      ["missing", undefined],
      ["malformed", "editagent_locale=%61r"],
      ["unsupported", "editagent_locale=fr"],
      ["oversized", `editagent_locale=ar${"x".repeat(4096)}`],
      ["duplicated", "editagent_locale=en; editagent_locale=ar"],
      ["identically duplicated", "editagent_locale=ar; editagent_locale=ar"],
    ]) {
      await check(`${label} locale cookie defaults to English`, async () => {
        await documentLocale(await request(origin, "/sign-in", cookie), "en");
      });
    }
    for (const path of ["/api/projects", "/auth/me", "/health", "/ready"]) {
      await check(`${path} retains its non-page response`, async () => {
        const baseline = await request(origin, path);
        const arabic = await request(origin, path, "editagent_locale=ar");
        assert.equal(arabic.status, baseline.status);
        assert.equal(arabic.headers.get("cache-control"), baseline.headers.get("cache-control"));
        assert.equal(arabic.headers.get("content-type"), baseline.headers.get("content-type"));
        assert.doesNotMatch(arabic.headers.get("content-type") ?? "", /text\/html/);
        await Promise.all([arabic.body?.cancel(), baseline.body?.cancel()]);
      });
    }
    await check("immutable framework asset keeps its cache policy", async () => {
      const response = await request(origin, asset, "editagent_locale=ar");
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control"), /max-age=31536000.*immutable/);
      await response.body?.cancel();
    });
    for (const locale of ["ar", "en"]) {
      const validProject = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
      for (const path of [
        "/unknown-page",
        "/unknown-page.txt",
        "/projects/bogus",
        `/projects/${validProject}/media/bogus`,
        `/projects/${validProject}/renders?job=bogus&timeline=${validProject}`,
        "/demo",
      ]) {
        await check(`${locale} ${path} renders a localized HTTP 404`, async () => {
          const body = await documentLocale(
            await request(origin, path, `editagent_locale=${locale}`),
            locale,
            404,
          );
          assert.match(body, locale === "ar" ? /الصفحة غير متاحة/ : /Page unavailable/);
        });
        for (const kind of ["rsc", "prefetch"]) {
          await check(`${locale} ${path} ${kind} stays on the framework path`, () =>
            frameworkFlight(origin, path, locale, kind),
          );
        }
      }
    }
  });
}
if (failures) process.exitCode = 1;
