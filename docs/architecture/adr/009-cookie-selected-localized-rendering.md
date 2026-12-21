# ADR-009 — Cookie-selected English and Arabic rendering at stable URLs

- **Status:** Proposed
- **Date:** 2026-12-12
- **Direction approved by:** Project Owner, 2026-12-11. The approval covers cookie-based EN/AR selection that keeps the user-facing URLs, and is conditional on Technical Advisor consultation and this record.
- **Amended:** 2026-12-12 after UI-L1 probe evidence (decision 1 route classification; decision 6 `Vary`).
- **Approved for implementation:** Project Owner, 2026-12-12. Both amendments are approved: `no-store` instead of `Vary: Cookie` from the app, and per-locale SSG (`●`).
- **Acceptance:** this record is Proposed until the Owner accepts it. The implementation (UI-L1) and its QA (UI-QL1) are the evidence for acceptance.

## Context

The web app renders `<html lang="en" dir="ltr">` on the server. If localStorage holds `editagent:language = ar`, an inline boot script switches `lang`/`dir` before first paint. The typed message catalogs `en` and `ar` already live in one module (`apps/web/src/presentation/i18n.ts`). The client store's server snapshot is always English.

This has three problems:

- Server HTML is always English, so Arabic users get English markup until hydration.
- The server cannot pick a language.
- The language is invisible to any HTTP cache.

The Owner asked for:

- language selected by a validated cookie, with English as the default;
- the same application URLs, deep links, auth, project IDs and API contracts;
- no language flash, hydration mismatch or layout shift;
- locale-isolated caching;
- no migration of the whole app to dynamic rendering;
- a professional editor whose time axis is not mirrored.

Facts the decision relies on (Scout report UI-A2-S1, integration branch):

- Next.js 16.4.1 with `output: "standalone"` and no `rewrites`, `headers` or `redirects`. There is no `proxy.ts`/`middleware.ts`.
- The build route table marks these routes static (`○`): `/`, `/account`, `/assets`, `/brand-kits`, `/components`, `/fonts`, `/projects/new`, `/recovery`, `/settings`, `/sign-in`, `/sign-up`, `/_not-found`. Every other page is dynamic (`ƒ`). Every `api/`, `auth/`, `health` and `ready` handler is `force-dynamic`.
- Deployment is a single `web` container behind an Owner-provisioned TLS ingress. The repository has no CDN or reverse-proxy cache configuration. The ingress cache behaviour is not established.
- The BFF and auth handlers already send `Cache-Control: private, no-store`. No document or `Vary` policy exists.
- Auth cookies are `editagent_access`, `editagent_refresh` and `editagent_csrf`. CSRF is checked on cookie-authenticated writes.
- The editor time axis, ruler, transport, timecodes and waveform sit in explicit `dir="ltr"` containers. `--ui-inline-direction` is `1`/`-1` from the nearest `[dir]`.

Prototype probes run for the Advisor (UI-A2), recorded in `.local/ui-program/advisor/ui-a2.md`:

- A prerendered `[locale]` route ignored a cookie change until refresh, and the refresh discarded the draft.
- A stable segment kept the draft and focus.
- A mixed-script editor draft and its selection survived three in-place dictionary switches, including one with a stale prefetch in flight.
- A focused password field on a prerendered sign-in page survived an in-place swap.

## Decision

1. **One locale-bearing root.** Pages move under `apps/web/src/app/[locale]/…`, with one root layout. `generateStaticParams` returns `en` and `ar`.
   - The layout validates the parameter. Anything other than exactly `en` or `ar` is `notFound()`.
   - It renders `<html lang dir>` from the validated parameter, and hydration seeds the client from that same value. There is one source of truth, so no flash and no mismatch.
   - No page becomes dynamic because of locale. A page that is static (`○`) today is prerendered once per locale and is reported as SSG (`●`), because `generateStaticParams` supplies the locale. That is still build-time HTML. A page that is dynamic (`ƒ`) today stays dynamic. A page that was `○` or `●` must never become `ƒ`.
   - `api/`, `auth/`, `health` and `ready` route handlers stay outside `[locale]` and are unchanged.
2. **Request-time selection in `apps/web/src/proxy.ts`.**
   - The proxy rewrites page requests (documents, RSC navigations and prefetches) to `/<locale>/<path>` with `NextResponse.rewrite()`, preserving the query string.
   - The locale is `ar` only when the locale cookie is exactly `ar`. Anything else, including a missing, malformed, duplicated-and-conflicting or oversized value, yields `en`.
   - The matcher excludes `api`, `auth`, `health`, `ready`, `_next/static`, `_next/image`, `favicon.ico` and other static files. Its coverage is tested against the standalone build for all three page request types.
3. **Internal prefixes are not public URLs.** A direct incoming request for `/en/…` or `/ar/…` is redirected to the unprefixed path with the query preserved. The redirect applies only to the incoming path, never to the proxy's own rewrite, so it cannot loop.
4. **Locale cookie.**
   - Name `editagent_locale`. Value exactly `en` or `ar`.
   - `Path=/`, `SameSite=Lax`, `Max-Age` one year, and `Secure` when served over HTTPS.
   - It is not HttpOnly, because the client writes it. It carries no identity and is never read for authentication or authorization.
   - The legacy localStorage key `editagent:language` is migrated to the cookie once and then ignored.
5. **Switching keeps unsaved work.** A language switch:
   - updates the dictionary and the root `lang`/`dir` together in place, without remounting the `[locale]` segment;
   - then writes the cookie;
   - then invalidates or bypasses Router Cache entries and in-flight prefetches from the old locale before the next navigation.

   `router.refresh()` immediately after a switch is not allowed, because it can remount the segment and lose the draft. If selective invalidation cannot be guaranteed, the next intentional navigation after edits are saved or discarded is a fresh document request. While unsaved editor state exists, the switcher follows the Figma "Unsaved edits" variant: it keeps the current locale until the person saves, or chooses to keep editing.

6. **Caching.**
   - Every cookie-selected HTML and RSC response, public pages included, carries `Cache-Control: private, no-store`.
   - The isolation control is `no-store`: no shared or browser HTTP cache may store these responses, so none can serve one locale's or one user's response to another request.
   - `Vary` is defence in depth, not the control. Next.js 16.4.1's App Router page runtime replaces any `Vary` set in `proxy.ts` with its own list (`rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch`, plus `Accept-Encoding`), so `Cookie` cannot be added from the app without a custom server or framework patch. Both are rejected. UI-L1 evidence: `.local/ui-program/evidence/ui-l1/report.md`. `Vary: Cookie` alone is never treated as sufficient protection for authenticated or personalized content. Framework-required `Vary` values are preserved. Immutable static assets (`/_next/static/…`) keep their own long-lived caching, independent of page responses.
   - Ingress cache configuration is a mandatory staging verification item, deferred until staging by Owner decision, 2026-12-12. Before staging:
     - identify the actual ingress, reverse proxy, CDN and cache layers;
     - prefer bypassing cache for locale-dependent application pages;
     - preserve `private, no-store`;
     - use a locale-aware cache key only if eligible public pages are ever cached;
     - verify Arabic/English isolation through the deployed ingress.

     No infrastructure or production ingress change is made without separate authorization.

   - Shared prerender output is keyed by locale path and never contains user data.
   - The final headers are verified at the ingress before staging is enabled.
7. **Direction.**
   - Layout uses logical properties and `--ui-inline-direction`. No `rtl:`/`ltr:` variants and no `:dir()`.
   - Time stays left to right in both languages. The timeline, ruler, transport, timecodes, waveform and numeric fields keep their explicit `dir="ltr"` containers.
   - No ancestor of a time-axis container may apply a mirroring transform. In Arabic, ruler values increase to the right, pointer scrubbing and ArrowRight advance time, and previous and next keep their order.
8. **Content.** Mixed-script user content keeps the existing bidi rule (`displayText`, `<bdi dir="auto">`, `isolateText`). Public marketing pages may later use explicit locale URLs. Authenticated application URLs stay stable.

## Consequences

- The root layout no longer needs the language half of the boot script. The theme half stays. The documented boot-script hash in `docs/ui/workspace.md` changes and must be updated together with any future CSP.
- The static route count doubles (one prerender per locale). Build time grows by roughly that amount.
- Every page response becomes `private, no-store`. With no CDN, there is no edge caching to lose. An ingress that ignores `Vary` still cannot mix locales, because nothing is stored. Page responses will not carry `Vary: Cookie` from the app (see decision 6).
- The `[locale]` segment is an internal path. Links, redirects, `next/link` hrefs and `returnTo` targets keep using unprefixed URLs. Tests assert this.
- The language switch touches the root layout, the preferences store, the auth and public header toggle, and the Settings picker. Nothing in `apps/api` or `packages/*` changes.

## Validation

See the [implementation and acceptance evidence](evidence/009-evidence.md).

UI-QL1 verifies, on the production standalone build:

- the initial render in both languages;
- switching, cookie persistence, refresh and deep links;
- cross-user and cross-locale cache isolation, including the response headers and consecutive Arabic and English requests to the same URL;
- a missing, malformed, unsupported, oversized or duplicated cookie falling back to English;
- `/_next/static` assets keeping their immutable caching;
- authentication and CSRF unchanged;
- hydration consistency;
- RTL layouts and mixed-language content;
- timeline and playback direction in Arabic;
- switching with an unsaved editor draft (draft, selection and focus kept);
- the proxy matcher across document, RSC and prefetch requests;
- the redirect of direct `/en/…` and `/ar/…` requests;
- the build route table: today's `○` pages appear as `●` once per locale, `ƒ` pages stay `ƒ`, and nothing moves to `ƒ`;
- the not-found and error boundaries render `lang`/`dir` for both locales;
- the prefix redirect does not loop under any standalone `HOSTNAME` bind (`0.0.0.0`, `localhost`, `127.0.0.1`).

## Alternatives considered

- **`next.config` `beforeFiles` rewrites with a cookie `has` condition.** Rejected. The Advisor preferred one code path with explicit validation, plus coverage of RSC and prefetch requests that can be tested in the proxy. Config rewrites cannot express "exactly `ar`, otherwise `en`" with malformed-value handling as clearly.
- **Two thin root layouts (`(en)` and `(ar)`).** Rejected. They duplicate the root and risk remounting on switch.
- **Make every page dynamic and read `cookies()`.** Rejected. This would turn static pages dynamic without a demonstrated need, which the Owner ruled out.
- **Keep client-only switching with the boot script.** Rejected. The server HTML would stay English and the language would stay invisible to caches, which does not meet the requirement to resolve the language before the first render.
- **Public locale URLs for the application.** Rejected for authenticated routes by Owner direction. They remain allowed for future marketing pages.
