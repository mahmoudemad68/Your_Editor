# Testing EditAgent

Run commands from the repository root with the pinned Node/pnpm/Python toolchain.
`pnpm install --frozen-lockfile` installs dependencies. `pnpm check` retains all
accepted Node, Python, integration and harness-browser regressions.

## Unit tests

New/refactored TypeScript domain tests use Vitest with explicit imports and
`*.test.ts` alongside the behavior. Shared config: `tools/test/vitest.config.mts`.
Use deterministic IDs/clocks, small fixtures, and observable behavior assertions.
The domain suite is migrated without removing its assertions. Other working
`node:test` suites remain: migrate them gradually when changing their tests,
rather than rewriting hundreds of tests. Production domain imports remain free
of frameworks/infrastructure.

```sh
pnpm test:unit
pnpm --filter @editagent/domain exec vitest run --config ../../tools/test/vitest.config.mts src/modules/jobs/job.test.ts
pnpm test:coverage
```

The **sole authoritative percentage gate** is Vitest/V8 domain coverage: all
`src/**/*.ts` production files, including unimported code, excluding only tests
and declarations; **lines >=80%**. LCOV and JSON summary go to
`packages/domain/coverage/`. CI's `pnpm test` executes this gate; report-existence
checks for the other packages remain supplemental. The isolated
`domain-coverage-gate.test.mjs` runs this same config against temporary low-covered
code and requires exit 1, then deletes it. Never add exclusions to inflate coverage.

Python keeps `workers/ai-worker/tests/test_*.py`, worker-local fixtures/conftest,
pytest + pytest-cov and coverage.xml. Use explicit fixture teardown and seeded
inputs; integration tests can use the registered `integration` marker. Avoid
network or wall-clock dependence in unit tests. No Python percentage gate is
required by this story.

```sh
pnpm --filter @editagent/ai-worker test
(cd workers/ai-worker && uv run pytest tests/test_config.py)
```

## Integration tests

`tests/integration/support/containers.mjs` provides reusable PostgreSQL, Redis
and **actual MinIO** helpers. Services use digest/commit-pinned images, random
host ports, test-scoped credentials, and real readiness. The combined sample
creates/reads PostgreSQL data, SET/GETs Redis and PUT/HEAD/GETs a MinIO object.
Concurrent startup, cleanup of partial failures and `finally` teardown isolate
runs. Docker absence fails explicitly both locally and in CI; there is no silent
skip. To work without Docker, choose unit commands instead of claiming integration
coverage. Bound timeouts; end clients, streams and containers on every outcome.

```sh
pnpm test:integration
pnpm test:services pnpm --filter @editagent/media-worker test
node --test tests/integration/domain-coverage-gate.test.mjs
```

The convenience `test:services` wrapper is for tests compatible with MinIO.
SeaweedFS-specific S3 contract tests deliberately require product storage; run
the full `pnpm check` against the Compose services as CI does. Do not substitute
MinIO and weaken those storage assertions.

MinIO community is archived and the upstream image/download distribution is
unavailable. The helper builds the final release from checksum-verified source
(commit `9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a`) with the pinned Go base,
then runs a non-root scratch container. The first build is slower; subsequent
runs reuse that local image. It is test-only, never product object storage.
Managed-cloud builds accept an optional BuildKit CA secret; TLS stays enabled.

## Fixtures

Canonical inputs: [tests/fixtures/media](../../tests/fixtures/media/README.md).
Six synthetic files below 5 MB, manifest with hashes/metadata, reproducible FFmpeg
source. `git lfs pull` checks out binaries; `pnpm test:fixtures` rejects pointer
text and verifies hashes/FFprobe metadata. CI enables LFS on checkout. Do not
regenerate on each test run or scatter copies under individual applications.

## Visual regression

`pnpm render:visual` compares every timeline and fixture render of `pnpm render:test` with reviewed
reference frames. [visual-regression.md](visual-regression.md) says how to run it, read a failure and
update the references.

## Browser tests

**Harness E2E** (`apps/web/e2e`) is fast, controlled testing of sessions,
upload interruption, job/retry UI, Redis continuity recovery and SSE shutdown.
Its test-owned servers/controls are appropriate for those isolated cases and
must not be presented as real-stack upload proof.

```sh
pnpm test:e2e
pnpm --filter @editagent/web exec playwright test --config tests/playwright.config.ts e2e/job-transport-recovery.spec.ts
```

Playwright uses Chromium, one worker and explicit semantic waits. Use role/label
selectors, deterministic metadata predicates and bounded timeouts; no arbitrary
sleep for processing readiness. Never mock metadata in the walking skeleton.
Authenticate through normal UI/session boundaries. Abort streams and remove
fixture resources in teardown. Traces are retained on failure, screenshots only
on failure, result metadata always available under the configured test-results.
Do not attach credentials or authorization headers to logs. Trace files contain
browser activity: restrict artifact access/retention and sanitize exported evidence.

**Full-stack walking skeleton** is separate US-117 coverage of actual Compose
web/API/PostgreSQL/Redis/SeaweedFS/media-worker and real FFprobe processing.
Its primary flow uses no test-control API or database insertion. It complements,
and never replaces, the harness suite.

```sh
pnpm test:walking-skeleton
pnpm test:walking-skeleton --verify-failure  # stopped worker negative proof + healthy flow
# Only when the current production images are already built:
pnpm test:walking-skeleton --skip-build --verify-failure
```

The runner uses a disposable `walking-skeleton` Compose project and removes only
its volumes, preserving historical product volumes. It starts from `down -v`,
validates config, builds the actual runtime images, starts storage through the
accepted firewall installer, creates the test bucket/CORS policy, and waits for
health. It starts no AI/GPU/transcription models. Authentication is real
UI signup/signout/login; Project creation/upload are UI-only. The fixture has
exact h264, 320×180, 25/1 fps, 2000000 µs expectations. Metadata must arrive through
actual media-worker/FFprobe. No derivative completion is required. The optional
negative proof stops media-worker, requires the same metadata assertion to fail
within eight seconds, captures `negative/runtime/` **before** restarting the worker,
then restores the worker and reruns
healthy with separate `healthy/runtime/` diagnostics. The negative snapshot includes
Compose/container state, logs, durable Job rows, capture time and proof JSON; it
records the actual Queued state rather than later recovered state. A zero exit or a different failure stage invalidates the proof. The checker parses
execution errors only; source text and attachments cannot satisfy the expected
metadata assertion. Its regression also rejects a captured real authentication
error and accepts a captured real metadata timeout.

Docker and storage-firewall root/sudo privileges are prerequisites. Existing
storage subnet conflicts fail clearly: stop the other stack or remove its empty
network first. Hosts without the required IPv6 firewall backend fail closed; use the dedicated
GitHub-hosted job or a supported local Docker host for the real-stack proof. Managed-cloud image builds batch equivalent source COPYs
and supply build-only CA/proxy trust to fit VFS storage; ordinary hosts/CI use
unmodified production Dockerfiles. TLS is never disabled.

The dedicated `Walking skeleton E2E` workflow runs for PR changes in apps,
workers, packages, infra, tests, tools/test, compose files, package/lock/workspace
files, TS configs, LFS attributes or the workflow itself. Concurrency cancels
superseded PR runs. Standard/GPU configs remain validated; the test is CPU-only.
CI reuses Chrome from the recorded runner toolchain; hosts without it use a
bounded download fallback. The exact browser version is printed in the job log.
A 15-minute safety timeout allows runner setup; target full-job duration is ten
minutes. Both expected-negative and healthy evidence are uploaded.

Failure output: `.local/walking-skeleton-artifacts/`: retained trace, failure
screenshot, result metadata, browser console/status summary, Compose status,
service logs and safe durable Job status diagnostics. Before upload the sanitizer
redacts cookies/authorization/CSRF, passwords, request bodies, JWTs, URL credentials
and signing values in structured query/header pairs, URLs/fragments and raw text.
It handles known raw/percent/form/base64 secret variants, UTF-8 base64 bodies,
nested JSON and ZIP entries/names. Archive nesting is limited to three levels
and 64 MiB expanded bytes; unsupported archives fail publication closed.
Known text artifact extensions are decoded even with terminal controls. CSI/OSC
escapes and unsafe controls are removed, malformed UTF-8 logs use replacement
characters, and UTF-16 BOM text becomes UTF-8. Binary signatures (including
screenshots/media/fonts/icons) take precedence; recognized binary blobs remain
byte-identical. Unknown opaque formats fail closed. ZIP extensions/prefixes
require valid, readable archives, including CRC and nested-archive validation.
The independent auditor imports no sanitizer classifier or detection patterns:
it scans raw known-secret encodings and a terminal-normalized ASCII projection,
then separately decodes/parses structured text. Even binary evidence receives
the raw scan; a binary secret causes publication failure rather than corruption.
Actual services.log input control/ANSI presence is captured beside each runtime
snapshot; sanitizer and auditor report services-log counts. A separate post-sanitization
audit checks structured fields, text, decoded bodies and archives and prints
counts only. The upload step requires both sanitizer and audit success. Ephemeral generated passwords live outside the artifact tree in a
0600 file, are redacted, then deleted. Screenshots show masked password inputs.
The sanitizer has an executable regression test. Artifact retention is seven
days; names include the workflow run ID. Startup/test failures still collect
logs, preserve nonzero exit and always run `down -v --remove-orphans`.

### Signed URLs in browser evidence

A signed URL is a credential until it expires, and a browser can write one to its console, its network
log or a Playwright trace. No signing value may reach published evidence.

| Collector                                                    | What it holds                                                                                                           | Where it may go                                                                                                                                 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Walking skeleton, `apps/web/walking-skeleton/upload.spec.ts` | Raw console text and page addresses in the `browser-diagnostics` attachment. For responses only method, path and status | `.local/walking-skeleton-artifacts`, published only through the gate below                                                                      |
| Walking skeleton, `tests/walking-skeleton.config.ts`         | Trace and screenshot of a failed test. A trace has every request URL                                                    | The same directory and gate                                                                                                                     |
| Harness E2E, `tests/playwright.config.ts`                    | Trace and screenshot of a failed test                                                                                   | Stays in the ignored `apps/web/test-results`. No workflow uploads it, and nothing sanitizes it. Do not attach one to an issue or a pull request |
| Demo journeys (`graduation`, `reel`, `caption`, `silence`)   | Trace, video and automatic screenshots are off                                                                          | CI uploads only the named files of the public directories                                                                                       |

The gate is the `Collect and sanitize runtime diagnostics` step of `.github/workflows/e2e.yml`. It
runs `tools/test/sanitize-artifacts.py` and then the independent `tools/test/audit-artifacts.py`, and
the upload step runs only when both succeed. The sanitizer keeps the host, the path and the names of
the query parameters. It replaces the value of every `X-Amz-*` parameter and of every other parameter
whose name marks a credential, in text, JSON, encoded bodies and trace archives. Other values stay.

Consequently:

- Files are raw until the sanitizer has run, so copy nothing out of the directory before that.
- A new collector drops the query strings itself, as the response collector does with `pathname`, or
  writes to a directory that this gate covers. A new upload step needs the same gate.
- A storage that signs with other parameter names needs those names in both scripts, with a case in
  `tests/integration/support/sanitizer-regressions.py`, before its URLs can appear in evidence.

### Prompt-to-reel journey

`apps/web/reel-demo` is the MVP end-to-end test (US-321). It runs in the `real production render`
job of CI, inside `pnpm render:test --graduation-demo`, and the required `ci` check needs that job.
The job already has the real API, web app, workers, Small model on the CPU, and renderer. A job of
its own would build all of those images again, and the walking skeleton has no model and no renderer.

A browser fills in the wizard (prompt, Instagram Reel, 9:16, 45 seconds), uploads the
[podcast fixture](../../tests/fixtures/podcast/README.md) and waits for its analysis. The packaged
agent worker then edits and renders it, and the test checks the result against the platform preset.

Two steps are not what a creator does today:

- The replies of the language model come from a [cassette](../../tests/fixtures/podcast/README.md#cassette).
- The web app has no planner, so the wizard cannot start a run. The test checks that it says so,
  creates the timeline in the editor, and sends the run request with the browser's session. The
  driver then gives the run the wizard's prompt. When the wizard can start a run, the test fails at
  `browser-wizard-planner-boundary` and has to use the button.

The report `.local/reel-public/report.json` names the phase that failed. It holds counts, times,
codes and hashes, never the transcript.

| Broken stage                       | Phase in the report                    | Check that fails                                                                 |
| ---------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------- |
| Sign-up or session                 | `browser-authentication`               | The signed-in header                                                             |
| Wizard                             | `browser-wizard`                       | The review shows the preset; the stored brief holds it                           |
| Upload, inspection                 | `browser-upload-inspection`            | "Video checked and prepared" is done within 90 s                                 |
| Transcript or silence analysis     | `browser-source-analysis`              | "Speech analysed" is done within 180 s; the known words were heard               |
| Editor, timeline                   | `browser-timeline`                     | A stored timeline with an id and hash                                            |
| Run admission                      | `browser-run-admission`                | The run route accepts the timeline                                               |
| Model replies, planning, tools     | `browser-agent-edit`                   | The run reaches `Rendering` within 120 s                                         |
| Render, output validation          | `browser-render`                       | The run is `Completed` within 420 s                                              |
| A skipped stage                    | `browser-run-outcome`                  | Only `audio` and an unneeded `cleanup` may be skipped                            |
| Length, size                       | `browser-preset-compliance`            | 40.5 to 49.5 s, below the platform cap, 1080x1920, sound, the edited timeline    |
| Highlight selection, caption words | `browser-selected-speech-and-captions` | Opens with the best hook, omits the worst sentence, a caption for each kept word |
| Result page                        | `browser-playback-download`            | Playback and a download with the validated hash                                  |
| Agent worker                       | `packaged-agent-worker`                | The packaged worker ends with `PASS`                                             |
| Downloaded file                    | `independent-media-verification`       | FFprobe finds the same format, size, frames and length                           |
| Sound of the cut                   | `independent-selected-sound`           | Each clip sounds like the source at its place                                    |
| Burned-in captions                 | `independent-burned-in-captions`       | Caption pixels in each clip, inside the safe zone                                |
| Loudness                           | `independent-loudness`                 | Not silent; the preset target once the run has an audio stage                    |

**Loudness is measured and reported, not required yet.** The Reels preset asks for -14 LUFS, but the
agent has no audio step and reports the `audio` stage as `tool_unavailable`. When the run no longer
skips that stage, the target becomes a requirement without a change of the test.

The browser test stops after 540 seconds. It needs the services of `pnpm render:test
--graduation-demo`, so it does not run alone. A nightly run with a live model is deferred: there is
no approved provider, and the agent loop accepts only replay models today.

## CI and debugging

Fast CI runs frozen installation, LFS integrity, build/lint/architecture/typecheck,
all tests (including Testcontainers and the domain gate), coverage artifacts and
existing harness E2E. Each explicit CI gate runs once; CI does not repeat
`pnpm check` after these steps. The generated API-client gate executes inside
`pnpm test`, without a duplicate standalone step. The local aggregate command
keeps its full meaning. Run one test as shown above before broad checks. Coverage
files reside in each package's coverage directory; Playwright traces can be
opened with `pnpm --filter @editagent/web exec playwright show-trace <trace.zip>`.
Always preserve the failing exit code while collecting evidence and cleaning up.

The test-only MinIO image uses the final archived upstream release and checked-in
`tests/integration/support/minio.go.mod` / `minio.go.sum` with patched dependencies.
Builds use `-mod=readonly`; lockfile content automatically changes the image cache tag
and the mandatory `image test-minio` SBOM/Trivy scan. The initial upstream binary
had 4 Critical and 35 HIGH findings; the patched binary has zero of both. These
are test-only dependency fixes, separate from accepted production image debt.

The migrations need the pgvector extension, so a plain `postgres` image cannot run them. A test that
starts its own PostgreSQL uses `infra/postgres/Dockerfile`, as the helpers do.
`tests/integration/asset-search.integration.test.mjs` also needs the embedding models that the build of
the AI worker stores in `.local/embedding-models` (about 700 MB).

PostgreSQL and Redis helpers build the accepted `infra/postgres/Dockerfile` and
`infra/redis/Dockerfile`, including their existing gosu/OpenSSL patches; directly
running the upstream base images would reintroduce 1 Critical/21 HIGH PostgreSQL
rows and 4 HIGH Redis rows. Their test image tags hash the Dockerfile/support
inputs. These same runtime builds are already required in supply-chain CI. No
security ignores or production runtime changes are used to repair those findings.
The shared Vitest config also participates in Turbo's global cache key, so a
coverage/configuration edit cannot reuse an older domain gate result.

### Silence review journey

`apps/web/silence-demo` is the end-to-end test of [creator-reviewed silence removal](../contracts/silence-review.md).
It runs in the `real production render` job of CI, which the required `ci` check needs. That job
already has the real API, web app, workers, Small model on the CPU, and renderer. The walking
skeleton has no model and no renderer.

A browser uploads the [silence fixture](../../tests/fixtures/silence/README.md), waits for its
analysis, reviews the two cuts, confirms them and renders the result. Nothing is confirmed without
the browser. The report `.local/silence-public/report.json` names the phase that failed:

| Broken stage                           | Phase in the report              | Check that fails                                                                    |
| -------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------- |
| Upload or inspection                   | `browser-upload-inspection`      | The video becomes `Ready` within 60 s                                               |
| Transcript, silence or speech analysis | `browser-source-analysis`        | Analysis complete within 100 s, 18 known words, two silences                        |
| Proposal                               | `browser-silence-proposal`       | Two cuts, each inside a gap of the fixture                                          |
| Confirmation                           | `browser-creator-confirmation`   | Nothing changed before the confirmation; the editor shows the new timeline after it |
| Saved timeline                         | `browser-saved-timeline`         | The stored timeline is shorter by the cuts and keeps every word                     |
| Render                                 | `browser-render`                 | The export is `Completed` within 90 s                                               |
| Rendered length                        | `browser-rendered-duration`      | The API reports 6.7 s, less than 4 frames off                                       |
| Rendered content                       | `browser-export-analysis`        | The same model hears the same 18 words in the uploaded export                       |
| Downloaded file                        | `independent-media-verification` | FFprobe finds the same hash, frames, length and an audio track                      |

The browser test stops after 330 seconds. It has no route mocks, and it needs the services of
`pnpm render:test --graduation-demo`, so it does not run alone.
