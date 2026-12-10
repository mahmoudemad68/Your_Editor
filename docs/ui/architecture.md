# Live/demo capability boundary

Batch B2 adds typed capability ports, a live and a demo implementation of them, one server-side mode decision and isolated route groups. This page describes what was built. The decisions behind it are D2, D3, D8 and D9 in [decisions.md](decisions.md); the original proposal is [discovery.md §7](discovery.md).

## Layers and files

All paths are under `apps/web/src/`.

| Layer                  | Files                                                                                                                                                                                                            | May import                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Contracts (pure types) | `contracts/workspace-mode.ts`, `contracts/identifiers.ts`, `contracts/capability-outcome.ts`, `contracts/{analysis,agent,history,assets,captions,exports,project-settings}-port.ts`, `contracts/capabilities.ts` | other contracts, the existing root contracts (`*-contract.ts`), `@editagent/schemas` types |
| Demo adapters          | `infrastructure/demo/*.ts`, `infrastructure/demo/fixtures/*.ts`                                                                                                                                                  | contracts and other demo modules only                                                      |
| Live adapters          | `composition/live-capabilities.ts` (new ports) wrapping the existing transports in `presentation/{browser-project-api,editor-api,media-library-api,job-status-api,job-event-stream}.ts`                          | contracts, presentation transports                                                         |
| Mode decision (server) | `composition/workspace-mode.ts`                                                                                                                                                                                  | contracts, `infrastructure/demo/scenarios.ts` (data only)                                  |
| Client composition     | `composition/workspace-client.tsx` (live bundle), `composition/demo-workspace-client.tsx` (demo bundle)                                                                                                          | contracts, presentation, infrastructure                                                    |
| Presentation           | `presentation/workspace/workspace-provider.tsx`, `demo-banner.tsx`, `demo-entry.tsx`, `demo-editor-placeholder.tsx`, `planned-route.tsx`, `route-states.tsx`                                                     | contracts, presentation — never infrastructure                                             |
| Routes                 | `app/(auth)`, `app/(workspace)`, `app/(demo)`, `app/(public)`, `app/not-found.tsx`                                                                                                                               | composition, presentation, contracts — never infrastructure                                |

The existing dependency-cruiser rules enforce the two hard edges without change: `presentation-no-infrastructure` (presentation and the whole `app/` tree cannot import infrastructure) and `infrastructure-no-presentation` (demo adapters cannot import presentation). A test (`infrastructure/demo/demo-adapters.test.ts`) additionally checks that demo modules import only relative contract/demo paths and contain no `fetch`, `XMLHttpRequest`, `EventSource` or `WebSocket`.

`EditorApi` moved from `presentation/editor-api.ts` to `editor-contract.ts` so contracts and demo adapters can use it without importing presentation; `presentation/editor-api.ts` re-exports it and its transport is unchanged.

## Ports and outcomes

`contracts/capabilities.ts` defines `WorkspaceCapabilities`, the bundle a workspace receives:

- existing ports, unchanged: `projects: ProjectApi`, `media: MediaLibraryApi`, `editor: EditorApi`, `jobs: JobStatusApi`, `jobEvents: JobEventStream`;
- new ports: `analysis`, `agent`, `history`, `assets`, `captions`, `exports`, `projectSettings`;
- `mode` (fixed for the bundle's lifetime) and `dispose()`.

New ports return `CapabilityOutcome<T>`: `success`, `unavailable` (with an `UnavailableReason` code), `conflict`, `unauthenticated` (no valid session; presentation starts re-authentication), `forbidden` (signed in but not allowed; `cause: "forbidden" | "revoked"`), `not-found`, `cancelled` and `error` (safe message, `retryable`). `fromApiResult` maps HTTP 401 to `unauthenticated` and 403 to `forbidden`. Each new port also exposes a synchronous `availability` descriptor so UI can show a "not available" state without calling. Media time stays canonical: integer microseconds as decimal strings (`MicrosecondString`, ADR-008); no port carries float seconds. `isMicrosecondString` accepts only canonical decimals from `0` (the domain minimum: media time is non-negative) to `9223372036854775807` (int64 maximum, the schemas' upper bound).

`UnavailableReason` codes: `PLANNER_NOT_CONFIGURED`, `NO_WEB_ROUTE`, `NO_BACKEND_API`, `DEMO_ONLY`, `NO_PREPARED_RESULT`.

## Live implementation

`createLiveWorkspace(transports)` in `composition/live-capabilities.ts`:

| Port                                     | Live behaviour                                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| projects, media, editor, jobs, jobEvents | the existing same-origin transports, unchanged for production identities                                                               |
| analysis.readOverview                    | existing `/api/projects/:p/media/:m/analysis` route; the document is validated with `parseMediaAnalysis` (loaded on demand) and mapped |
| analysis.requestRetry                    | `unavailable` `NO_WEB_ROUTE`                                                                                                           |
| agent.startFromPrompt                    | `unavailable` `PLANNER_NOT_CONFIGURED`; readRun/cancelRun `NO_WEB_ROUTE`                                                               |
| history, assets, projectSettings         | `unavailable` `NO_BACKEND_API`                                                                                                         |
| captions.readTracks                      | saved timeline's `captionsV1` via the existing editor route; `proposeCorrection` is `DEMO_ONLY` (D5)                                   |
| exports                                  | render/job/cancel/download via the existing editor routes; `validateOutput` `NO_WEB_ROUTE`                                             |

Unavailable capabilities resolve without any request and never return fixture data.

## Demo implementation

`createDemoWorkspace(scenarioId, options)` in `infrastructure/demo/workspace.ts` builds every port from one `DemoRuntime`:

- **Deterministic identities.** Every identifier is `demo_<kind>_<n>` from a per-workspace counter, or a fixed `demo_…` fixture identity. Hash-like fields are `demo_sha_…` tokens, never real hashes.
- **Cancellation and disposal.** Every simulated step is an `AbortSignal`-aware timer tracked by the runtime. Aborting resolves `cancelled` (or rejects with `AbortError` for the existing `JobStatusApi`). `dispose()` clears every timer, stops running renders and agent runs, and releases event-stream listeners; `runtime.pendingTimers` is zero afterwards.
- **Scripts.** Each fixture has a per-operation script (`success`, `failure`, `conflict`, `forbidden`, `not-found`, `unavailable`), overridable per workspace. Renders run Queued → Running → Completed (or Failed); agent runs replay the fixture's authored plan stage by stage.
- **Truthful state.** The demo never computes edits. The timeline holds only the fixture's original snapshot and, where authored, one prepared after-state; edits and completed plans move to it, and anything else returns "no prepared result". Stale state hashes are conflicts. A completed render yields a `demo-sample` result labelled "Sample output — not a render of your media" with no URL; uploads are refused.
- **Storage namespace.** Persisted demo state (currently the sample project list) uses keys `editagent-demo:<scenario>:<fixtureVersion>:<name>`. Reads ignore values outside the demo identity space.
- **Fixtures.** `fixtures/{podcast-en,lesson-ar,mixed-language,failures}.ts` are authored text with `DemoProvenance` (`synthetic-fixture`, fixture version, author, licence, note). They contain no media, URLs, signed links, cookies, credentials, analyzer confidence, spend or approval claims; caption evidence is `human-timed` with `confidence: null`.

## Mode decision and routing

- `composition/workspace-mode.ts` reads only `process.env.EDITAGENT_DEMO_MODE`. The demo is enabled only by the exact value `enabled`. Results are plain serializable data (`DemoScenarioSummary`, `DemoWorkspaceMode`).
- `app/(demo)/layout.tsx` calls `notFound()` when the demo is disabled, so every demo route — including unknown paths below `/demo` — returns the application 404 and renders nothing demo-related. `app/(demo)/demo/page.tsx` and the demo editor page check again. `app/(demo)/demo/projects/[demoId]/layout.tsx` rejects identifiers that are not known `demo_` projects (production UUIDv7 identities never resolve). Demo routes are `force-dynamic`, so the flag is read per request and never baked in at build time.
- `app/(workspace)/layout.tsx` mounts `LiveWorkspaceClient`, which takes no mode input. A live route therefore cannot mount demo adapters, and no query parameter, header or cookie can switch it.
- `DemoWorkspaceClient` lives in its own module so that no demo adapter or fixture is bundled into a live route. In the production build, live route chunks contain only the two contract constants (the demo label and storage prefix), not adapters or fixtures.
- Every demo page shows `DemoBanner`: a top-level `<header aria-label="Demo mode">` (banner landmark) with a text "Demo" badge and the label **Demo data — simulated operations**, so the mode is never conveyed by colour alone. Demo pages are `noindex`.
- Boundaries: `error.tsx` in each group renders `RouteError` (focuses its heading; never shows the error message, digest or stack). `not-found.tsx` in `(workspace)`, `(demo)` and at the app root renders a non-disclosing "Page not found". `loading.tsx` sits on the async editor segments (`(workspace)/projects/[projectId]/editor`, `(demo)/demo/projects/[demoId]/editor`), below the `[projectId]` and `[demoId]` layouts that validate identifiers, so invalid identifiers keep a real HTTP 404 status rather than a streamed soft 404.
- `app/(workspace)/projects/[projectId]/layout.tsx` calls `notFound()` for any identifier that is not a UUIDv7 (including `demo_` identifiers), so every live project route — overview, editor, runs, renders, settings, media — returns a real 404. The editor page and the placeholder pages repeat the check.

## Demo identifiers never reach production

1. `createLiveWorkspace` wraps every live port with `refuseDemoIds`, which refuses identifier arguments (and `id`/`…Id` fields of request bodies) that start with `demo_` in any case, without making a request. User text such as project names, filenames and prompts is never inspected.
2. `composition/project-actions.ts` refuses `demo_` project and media identifiers with a 404 before calling the Project API.
3. The editor, analysis, job and multipart proxies already accept only UUIDv7 identities; tests confirm they reject demo identifiers without a request.
4. `safeReturnTo` never accepts a demo route or a demo identifier as a post-authentication target.

## Return targets

`safeReturnTo` (`presentation/auth-validation.ts`) is now an explicit route grammar: `/` and `/projects/<uuidv7>` keep their query and fragment as before; `/projects/<uuidv7>/editor` keeps only `media` and `timeline`, each a single UUIDv7 (an invalid or repeated value rejects the target); the placeholder routes return their path only. Every earlier rejection is kept (length > 2048, protocol-relative, backslashes, whitespace and control characters, malformed or encoded tricks, foreign origins). Auth pages, route handlers, `/welcome` and all `/demo` routes are rejected. Project identities must now be UUIDv7, matching every BFF proxy.

## Tests

| Test file                                        | Covers                                                                                                                                                                                                   |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `composition/workspace-mode.test.ts`             | exact-match flag decision, default disabled, catalog and resolution, no request inputs                                                                                                                   |
| `composition/demo-routes.test.tsx`               | demo layout, entry and editor routes throw the Next 404 when disabled; unknown/live ids 404 when enabled                                                                                                 |
| `composition/live-capabilities.test.ts`          | live `unavailable` outcomes with no request, delegation to existing transports, demo-id refusal, analysis mapping                                                                                        |
| `composition/demo-id-isolation.test.ts`          | project routes and BFF proxies never forward demo identifiers                                                                                                                                            |
| `composition/demo-mode-deployment.test.ts`       | compose, Dockerfiles, infra, workflows, `next.config.*`, `turbo.json`, every `.env*.example` and every package.json `scripts` entry never set `EDITAGENT_DEMO_MODE` or `NEXT_PUBLIC_EDITAGENT_DEMO_MODE` |
| `composition/workspace-routes.test.tsx`          | live `[projectId]` layout and editor page 404 for non-UUIDv7 and demo identifiers; valid identifiers render unchanged                                                                                    |
| `composition/route-boundaries.test.tsx`          | every `error.tsx` renders fixed copy (never the error message, digest or stack); not-found pages link to `/` or, in the demo, `/demo`                                                                    |
| `contracts/capability-outcome.test.ts`           | 401 → `unauthenticated`, 403 → `forbidden`, other status mapping; microsecond bounds `0` … int64 max                                                                                                     |
| `presentation/workspace/scenario-title.test.tsx` | native-script scenario names isolated in `<bdi>` with their own `lang` and `dir`                                                                                                                         |
| `infrastructure/demo/demo-adapters.test.ts`      | fixture hygiene, import boundary, demo ids, determinism, cancel/dispose with no timers, scripted success/failure/cancel, storage namespace                                                               |
| `presentation/return-target.test.ts`             | return-target grammar and redirect-attack matrix                                                                                                                                                         |

## Known limitations

- **Demo code ships in production builds (QA-UIB2-2, accepted).** The demo adapters and fixtures are compiled into every production build, including builds where the demo is disabled. Their client chunk is referenced only by the `(demo)` editor route and is reachable only at its hashed static URL under `/_next/static/chunks/`; no live route loads it. It contains synthetic, authored data only (no media, URLs, credentials, cookies or real user content). While `EDITAGENT_DEMO_MODE` is not exactly `enabled`, every demo route returns 404, so the demo cannot be used, only downloaded as static code. The build configuration is deliberately not changed to exclude it.
- **Mixed-script scenario names.** A scenario name in another script is stored separately (`nativeTitle` with `lang` and `dir`) and rendered in a `<bdi>` before the English title, so it does not depend on the bidi algorithm ordering a mixed string. The page itself stays English LTR; full Arabic RTL page layout belongs to the design batches (D10).
