# Release and rollback

US-113/115 closes gaps on accepted main `d8dedfa2416a7c1bb199fe2047899aed58e7f97b`. PR #18 is superseded; its MinIO/object-ingress/staging assumptions are not used. See [source gap analysis](gap-analysis.md).

## PR, main and images

PRs run tests, Gitleaks, production/dev Node audit, Python audit, Syft and Trivy. Missing/failed scans and unresolved Critical findings fail closed. Existing HIGH debt is reported without new suppression or acceptance. The synthetic temporary-Git canary proves Gitleaks returns nonzero; it is never added to project history.

Only `push` to accepted `main` may publish. Main scan/publication concurrency is keyed by commit so another merge does not cancel or replace its image build. Staging updates are serialized separately; GitHub may replace a superseded pending deployment, so the Owner can rerun the accepted main run for a retained SHA when needed. `workflow_dispatch`, ordinary/fork PRs and other branches cannot publish or deploy. The publishing job has `contents: read`, `packages: write`; scans have no registry-write permission. `GITHUB_TOKEN` authenticates GHCR. The exact scanned tar-loaded images are pushed without rebuilding:

```
ghcr.io/<lowercase-owner>/<lowercase-repository>-<service>:sha-<40-character-commit>
ghcr.io/<lowercase-owner>/<lowercase-repository>-<service>:main
```

Services: api, web, media-worker, render-worker, agent-worker, ai-worker, seaweedfs, postgres, redis. `test-minio` and the four images of the opt-in observability profile are scanned but never published as a product. A SHA tag that already refers to a different image config is rejected. The mutable `main` alias is for discovery; deployment uses `image@sha256:digest` only.

The 90-day `release-<SHA>` artifact contains `release.json`, per-image records, SPDX JSON SBOMs and a release bundle. Each record binds Git SHA, tag, registry digest, scanned image ID, SBOM filename and SHA-256. Assembly requires exactly nine services with matching commit and valid SBOM hashes. Download and retain known-good release bundles outside Actions retention for long-term rollback. GHCR tags/images and the release store must not be pruned while referenced by current/previous releases.

## Owner authorization and staging prerequisites

**No live deployment is authorized by this implementation task.** Live staging AC2 evidence remains pending explicit Owner authorization. The default deployment guard is disabled: `STAGING_CD_ENABLED` must be set to `true` by the Owner, and the `staging` GitHub Environment must have required human reviewers and prevent self-review. The job verifies those protection rules before SSH. Missing protection fails closed. The Coding Agent attempted to configure this Environment but GitHub returned HTTP 403 (environment administration is not granted to the integration); the Owner must complete this setup. Configure environment branch restrictions to `main` and choose a reviewer who can approve a deployment initiated by another actor. Do not enable CD until these controls and the host are ready.

Environment secrets: `STAGING_HOST`, `STAGING_USER`, `STAGING_PATH`, `STAGING_SSH_KEY`, `STAGING_KNOWN_HOSTS`. Use a verified host-key entry; StrictHostKeyChecking is never disabled. The workflow passes its read-only packages `GITHUB_TOKEN` to the remote Docker login via stdin, using an ephemeral Docker config, deleted on exit. No permanent registry PAT is required for automatic deployment. Manual rollback needs Owner-provisioned read-only package access if images are absent locally.

Provision a dedicated Linux amd64 Docker/Compose host (Compose supports `!reset`/`!override`), Python 3.11, OpenSSL, iptables/nft/nsenter and the existing SeaweedFS firewall prerequisites. The deployment account needs Docker and narrowly scoped passwordless sudo for the accepted isolation/secret-install scripts. It must not share this fixed storage subnet/container layout with development stacks.

Create `<STAGING_PATH>/shared/runtime.env`, mode 0600. Syntax is literal `UPPERCASE_KEY=value` or JSON-quoted strings; no shell expansion, interpolation or multiline values. Required: `POSTGRES_PASSWORD`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `AUTH_JWT_SECRET` (32+ characters), `AUTH_TRUSTED_ORIGINS` (exact HTTPS origins, separated by commas without spaces; `*` is refused), `S3_PUBLIC_ENDPOINT` (HTTPS), `SEAWEED_SECRET_DIR` (persistent absolute path). Set appropriate `POSTGRES_USER`, `POSTGRES_DB`, `S3_BUCKET`, `S3_REGION`, trusted proxy configuration and host S3 port too. Development secrets are rejected. These values are never bundled/uploaded.

TLS ingress/reverse proxy for web and S3 is provisioned by the Owner; published host ports stay loopback-only. The existing Master/Volume/Filer TLS/JWT configuration, pinned subnet, startup nonce acknowledgement and host/container firewalls remain authoritative. Deployment does not substitute MinIO, remove volumes or open internal storage ports.

Before enabling CD, replace any development-only Docker boot hook that rebuilds source with an Owner-installed service/drop-in that runs `infra/scripts/staging-boot.sh <STAGING_PATH>` after Docker starts. That hook resumes the recorded current immutable release through the same firewall-first path, using already-pulled images rather than requiring a persistent registry credential. Keep these deployed images in the host cache; boot fails closed if an image is missing. Preserve dependency ordering and run it as the authorized operator/root; validate reboot separately on the actual host. This implementation does not claim a staging reboot was executed.

### Localized page caching at staging ingress

Before enabling staging, identify each ingress, reverse proxy and CDN that can cache web responses. Verify that these layers preserve `Cache-Control: private, no-store` for locale-selected HTML and RSC responses and bypass their caches for those responses. Keep Next.js's framework-required `Vary` headers and immutable caching for `/_next/static/…`. If an eligible public page is ever approved for caching, use a locale-aware cache key. `Vary: Cookie` alone is insufficient for authenticated or personalized responses.

Through the deployed HTTPS ingress, send consecutive Arabic and English requests to the same public and protected application URLs with anonymous and distinct signed-in sessions. Include document, RSC navigation and prefetch requests. Verify the final headers, the requested language and direction, and isolation of account and project data. Record the result before staging is enabled. Ingress configuration requires separate Owner authorization.

## Deployment, smoke and failure

The workflow uploads the accepted bundle under `releases/<SHA>`, takes a host lock, validates image/SBOM identity and runtime settings, pulls immutable images, then uses existing SeaweedFS secret/network/firewall scripts before any storage listener starts. It performs `docker compose up --no-build --wait`, provisions the bucket through existing authenticated SigV4 bootstrap, then starts application services. Nothing is rebuilt on the host. GitHub staging concurrency and the host lock prevent simultaneous updates.

Smoke checks all 12 required Compose containers are running/healthy, every container's immutable image/config ID and revision match the release, and HTTP `/health` + `/ready` for all six application services. Dependency 503, missing/unhealthy container and wrong image/SHA fail. Each command/probe has a timeout; retry windows are bounded. Successful smoke atomically updates `current`, `previous` and `deployed.json`. A failed smoke leaves the current known-good release record intact; containers may have partially updated. Inspect safe `failed-compose-status.json` and deliberately roll back. Credentials, arbitrary container environment and raw exception text are not printed. Database schema rollback is not automated; check backward compatibility/backups before switching releases.

The first release that contains migration `0025_tool_budget_settlement.sql` cannot be rolled out next to older coordinators or workers. Follow the [0025 cutover](../tool-sdk/adding-a-tool.md#deploying-migration-0025) instead of a rolling update.

The first release that contains migration `0042_trace_context.sql` needs this order, because every writer of `jobs` names the new column even while tracing is off:

1. **Schema.** Start the new API first. It applies the migration before it serves; wait for its `/ready`. Older writers keep working against the new schema.
2. **Consumers.** Upgrade every worker, with `OTEL_EXPORTER_OTLP_ENDPOINT` unset everywhere. An older consumer rejects an envelope with a trace context, which fails the job for good.
3. **Producers of trace context.** Set `OTEL_EXPORTER_OTLP_ENDPOINT` only when no older worker runs any more. Leave two free PostgreSQL connections per API replica for the [trace lookup](../contracts/job-trace-context.md#limits-of-the-lookup).

Compose starts the workers without waiting for the API. A new worker that is up before the migration logs database errors (`42703`), repeats its loop every half second or less and recovers when the API is ready, so a single-host `up` needs no other step. A job that it reserved meanwhile is delivered again. To avoid the errors, run `docker compose up -d --wait api` before the rest.

**Rollback** runs the other way: unset the endpoint on every service and let the queues drain before an older worker starts, because queued envelopes keep their trace context. The column can stay.

The first release that contains migration `0043_agent_run_target.sql` needs this order. Every new admission of an agent run names its two columns, `target_platform` and `target_duration_us`, also when they are empty:

1. **Schema.** Keep the planner disabled. Start the new API first; it applies the migration before it serves. Wait for its `/ready`. Older writers keep working, because the columns can be null. A new API on the old schema cannot admit a run (`42703`).
2. **Readers.** Upgrade the web app and every `agent-worker`. Older ones do not know the target or the refusal `target_required`: an older API returns a wrong problem for it, an older web app rejects that run view and its proxy answers a request with a target with 400, and an older worker does not accept a configuration with a target.
3. **Planner.** Enable a planner only when the API, the web app and all workers have this release and the one that adds the planner settings. See [Turn on the Claude planner](#turn-on-the-claude-planner).

A short-form run from before this release has no target. It is not converted, and the new worker ends it with [`target_required`](../contracts/agent-planning.md#the-required-target) before any new effect. The creator starts a new run with both fields.

**Rollback** to a release without the target:

1. Disable the planner first, and keep it disabled while any reader or worker without the target runs. An older worker does not enforce the required fields, so on a run without them it would read the length in the text again.
2. Let the runs with a target finish, or cancel them, before an older worker starts. This query has to return no row:

   ```sql
   SELECT id, state FROM agent_runs
   WHERE target_platform IS NOT NULL AND state NOT IN ('Completed', 'Failed', 'Cancelled');
   ```

   The query matters: an older release that opens a waiting run as a short-form run does not look at the two columns, and its worker would read the length in the text. For a run that this release has opened, the target is in the configuration too. An older worker cannot read that one. It fails the run with `INTERNAL`, without a new model call or edit, and edits that were already saved stay in the timeline with their undo.

3. Roll back the workers and the web app, then the API. The columns, their check and their trigger can stay. Do not drop them: they are the record of what the creator set. An older API shows a finished run with a target like any other. It cannot show the reason of a `target_required` refusal correctly.

The first release that contains migration `0044_project_asset_credits.sql` needs the schema before two consumers. `render-worker` and `agent-worker` read the new table for every timeline, also for one without library music. They keep this order themselves: both ask the database for the columns that they read, and take no job before it has them. So a combined `up`, such as the application step of `staging_release.py`, cannot fail a queued render or run on the old schema.

- While a worker waits, `/health` is 200 and `/ready` is 503. It logs `schema.waiting` with the missing columns at the start and every 30 seconds. Jobs stay in their queues. A run that waits longer than its own deadline of 120 seconds ends with `DEADLINE_EXCEEDED`, as with any other delay.
- The API migrates, and the workers start to consume within about a second. An older worker keeps working on the new schema, because it does not read the table.
- After 10 minutes without the migration the worker logs `schema.wait.expired` and exits with code 1. Compose does not restart it. Time in which the database cannot be reached does not start the 10 minutes. A deployment notices earlier: the container turns unhealthy after about two minutes, and `up --wait` fails.

The next story that makes one of these workers read a new column adds it to `REQUIRED_SCHEMA` of that worker.

Migrations `0045_music_loop.sql` and `0046_agent_run_music.sql` are part of the same release, and `agent-worker` waits for them too. Every admission names the column `target_music_mood`, also when it is empty, and an older worker does not accept a configuration with a mood. For a rollback, let the runs with a mood finish or cancel them first (`target_music_mood IS NOT NULL` in the query for 0043 above).

Migration `0047_agent_run_broll.sql` adds `target_broll` in the same way, and `agent-worker` waits for it. Two things differ from music:

- A timeline with B-roll is a document of version 1.8.0. An API or a worker from before it cannot read such a timeline at all. Before a rollback, let the runs with B-roll finish or cancel them (`target_broll IS NOT NULL`), and expect their timelines to be unreadable until the next upgrade. Nothing changes them. The same holds for a timeline with a [transition plugin](../contracts/transitions.md), version 1.9.0. No agent run can make one yet.
- `agent-worker` asks the AI worker for the search. Without the AI worker, or on one without the embedding models, the search ends after 30 seconds and the run goes on without B-roll. The wait counts towards the deadline of the run (120 seconds before the render), so a slow run can end with `DEADLINE_EXCEEDED`.

**Rollback:** roll back the workers, then the API. The table and its trigger can stay, and the credits must not be dropped: they are the record of what a published video owes. An older render worker refuses a timeline with library music as an untrusted asset, and an older agent worker does not find its source. Such a timeline is not changed, and it works again after the next upgrade.

## Turn on the Claude planner

The planner is off by default, and a deployment without these settings behaves as before: every agent run ends with `PLANNER_NOT_CONFIGURED` and nothing is sent to a provider. Turning it on sends transcript text to Anthropic and costs money. It needs the decision of the Owner, and the release hold and the staging approval above still govern every deployment.

| Setting                                     | Read by           | Value                                                                                                                            |
| ------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `EDITAGENT_PLANNER_PROVIDER`                | API, agent worker | `anthropic`. Empty means no planner                                                                                              |
| `EDITAGENT_PLANNER_MODEL`                   | API, agent worker | `claude-sonnet-5-5`, which is the default and the only model on the list                                                         |
| `EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN`      | API, agent worker | What one run may reserve, 1,024 to 2,000,000. Default 400,000                                                                    |
| `EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN` | API, agent worker | What one run may reserve in millionths of a US dollar, 1 to 1,000,000 (1 USD). Default 750,000                                   |
| `EDITAGENT_RENDER_VERSION`                  | API, agent worker | The render catalog hash that the API already uses. With a provider, neither service starts without it                            |
| `EDITAGENT_ANTHROPIC_API_KEY_FILE`          | Agent worker      | The absolute path of the key file. With Compose: the path on the host, which the worker gets as `/run/secrets/anthropic_api_key` |

A service with an invalid or partial configuration does not start. Both services check the provider, the model, the limits and the render catalog hash. Only the agent worker knows where the key is, so only it refuses a missing or unusable key file: start it first, as below. The service names the setting and the problem and never a value. No setting holds the key itself, and none changes the endpoint.

**The key file.** Use a key of its own workspace in the Claude Console, with a monthly spend limit there: the limits of this repository are for one run, and only the Console has one for the account. Keep the file outside the repository and the release bundles. Compose mounts it as it is, so user 10001 of the container has to be able to read it, and the worker refuses a file that other users can read:

```sh
sudo install -d -m 0755 /etc/editagent
sudo install -m 0400 -o 10001 -g 10001 /dev/null /etc/editagent/anthropic-api-key
sudoedit /etc/editagent/anthropic-api-key   # one line, the key and nothing else
```

**Order.**

1. Finish the [0043 rollout](#deployment-smoke-and-failure): the API, the web app and every worker run a release with the target and with these settings. An older web app rejects a run view with `"planner": "configured"`, and an older worker ends such a run with `INTERNAL`.
2. Check the key with exactly one real request: `node tools/agent/claude-smoke.mjs --key-file <path>` from a built checkout, as a user who can read the file. It never repeats the request, also not after a 429 or a 503. It sends nothing whose worst case costs more than 0.05 USD, and it fails when the usage in the answer costs more than that.
3. Set the settings for the agent worker and restart it. Its log has `"component":"anthropic:claude-sonnet-5-5"`.
4. Set the same values for the API and restart it. From then on it opens runs for the planner.

With one Compose host and one `runtime.env`, a single `up` does steps 3 and 4 together. A run that the API admits before the worker is ready waits in the queue.

**Turn it off.** Remove the settings from the API and restart it, so no new run is opened. Let the open runs finish, or not: then remove them from the worker and restart it. A worker without the planner ends an open run without a call to the provider, and cancels its render if one is still open. Remove all the settings together, because one that is left over without the provider stops the start. To stop all calls at once, disable the key in the Console: every further call fails, and its run stops with `PROVIDER_UNAVAILABLE`.

**Change the key.** Write the new key into a new file with the same owner and mode, move it over the old one and recreate the worker (`docker compose up -d --force-recreate agent-worker`). The worker reads the file once, when it starts, so it uses the old key until then. Disable the old key in the Console when the new worker is ready.

**Change the model or a price.** Both are in the code, and a new value gives a new provider profile. Turn the planner off, let the open runs end, then upgrade the API and the worker.

**Costs.** Before each call a run reserves the worst case: every byte of the request as one token and the whole output limit, for three attempts. A run stops with `TOKEN_BUDGET` or `COST_BUDGET` before a call that does not fit into its limits, and after a reply that reports more than its call reserved. A project can have eight open runs. The recorded price is the list price of 2026-12-30 (`packages/agent-core/src/planner.ts`); compare it with the [current one](https://platform.claude.com/docs/en/about-claude/pricing) before you turn the planner on.

**What is sent.** The [planning contract](../contracts/agent-planning.md#data-sent-to-anthropic) lists it exactly: the words of the creator's revision, the text of the transcript, the chosen platform and length, and our prompts. No media, names, ids or file names are sent.

**Rollback** to a release without these settings: turn the planner off first, and wait until this query returns no row. Finished runs stay readable, except that an older web app rejects the view of a run with the configured planner.

```sql
SELECT r.id, r.state FROM agent_runs r JOIN agent_loop_sessions s ON s.run_id = r.id
WHERE s.configuration->>'planner' = 'configured'
  AND r.state NOT IN ('Completed', 'Failed', 'Cancelled');
```

## Rollback

After explicit Owner authorization, use the prior retained bundle and recorded digests, not an old source rebuild:

```sh
python3 /srv/editagent/current/infra/scripts/staging_release.py rollback \
  --root /srv/editagent --dry-run
# Review exact previous release.json, SBOM hashes and digest set first.
python3 /srv/editagent/current/infra/scripts/staging_release.py rollback \
  --root /srv/editagent
```

Alternatively select `--release-dir /srv/editagent/releases/<known-good-SHA>`. The same validation, lock, digest-based pull, firewall sequencing and smoke apply. Registry credentials, if required, use `--registry-user USER` and stdin; never command arguments. The previous pointer changes only after successful smoke and preserves the old deployment on same-release retries. `deployed.json` identifies the exact deployed commit and image set.

Safe implementation proofs:

```sh
python3 tests/integration/support/release-regressions.py
node --test tests/integration/release-observability.test.mjs
PATH=/path/to/pinned/scanners:$PATH python3 infra/scripts/secret-canary.py
pnpm test:walking-skeleton --verify-failure
```

Dry runs use temporary release stores and fake command transports; no SSH/staging/GHCR push occurs. Walking-skeleton smoke is explicitly a disposable local-test subset and makes no published-image/deployment claim. Real production publication begins only after accepted main; live staging/rollback/reboot remain Owner-authorized operations.

## Observability contract

`x-request-id` is an opaque correlation identifier, not a credential. IDs match `[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`; invalid/missing values are replaced. Browser SessionClient and upload adapter generate IDs; BFF preserves valid ones, API echoes/binds them, PostgreSQL Job payload/BullMQ envelope retains them and lifecycle logs use them. The real walking skeleton checks the browser-generated upload completion ID against API logs, durable Job and all worker lines for that Job.

TS Pino/AI structlog output JSON with service, level/message and request/job correlation. Application logging accepts operational metadata, not arbitrary error/request/credential objects. Request paths exclude queries. JobEvent v1 and queue semantics are unchanged. Unrelated startup logs do not fabricate Job IDs. Expected HTTP errors keep existing status/contract; unexpected server errors return safe `application/problem+json`, including `traceId` equal to the request correlation ID, not a fabricated exported span ID. OpenTelemetry exports traces and metrics only when it is configured; see [observability](../../infra/observability/README.md) and [trace context of jobs](../contracts/job-trace-context.md). Upgrade every worker before setting `OTEL_EXPORTER_OTLP_ENDPOINT`: an older consumer rejects an envelope with a trace context.

| Service       | Liveness     | Readiness   | Dependency probe            | Compose check |
| ------------- | ------------ | ----------- | --------------------------- | ------------- |
| API           | :3001/health | :3001/ready | PostgreSQL + Redis          | /ready        |
| web           | :3000/health | :3000/ready | API /ready, bounded 2s      | /ready        |
| media-worker  | :3200/health | :3200/ready | PostgreSQL + Redis          | /ready        |
| render-worker | :3200/health | :3200/ready | Scaffold: true after config | /ready        |
| agent-worker  | :3200/health | :3200/ready | Scaffold: true after config | /ready        |
| ai-worker     | :3200/health | :3200/ready | PostgreSQL + Redis          | /ready        |

Liveness stays 200 during dependency failure. Readiness 503 reports inability to accept useful work. SeaweedFS/Postgres/Redis retain their accepted native probes; they do not expose application RFC7807 routes. GPU AI uses the same health/readiness behavior and is not required for staging CPU deployment.

### API behaviour while PostgreSQL is unavailable

The API bounds both ways a request can wait for PostgreSQL. The settings are validated at startup; a value outside 100 through 60000 stops the process.

| Variable                        | Default | Bounds                                                                                               |
| ------------------------------- | ------: | ---------------------------------------------------------------------------------------------------- |
| `DATABASE_CONNECT_TIMEOUT_MS`   |    2000 | Opening a connection, or waiting for a free one in the pool                                          |
| `DATABASE_STATEMENT_TIMEOUT_MS` |    4000 | One SQL statement. PostgreSQL cancels it; the API stops waiting 500 ms later if no answer comes back |

Past either limit, or when the connection is refused or lost, the request gets `503` as `application/problem+json` with a `traceId`. The log line is `request.failed` with `errorCode: "database_unavailable"`; neither carries driver text, SQL or the connection URL. With the defaults a request normally fails within 2 seconds, or 4.5 seconds if its connection was already open when the outage began. A request that waited for a busy pool first and then hung can take the sum, 6.5 seconds. No restart is needed: the first request after PostgreSQL returns opens a new connection.

A `503` for a write does not say whether it committed. If the connection was lost during `COMMIT`, the change may be stored, so reload before repeating it. A connection that timed out is closed, never reused, so its unfinished transaction is rolled back.

- Keep `DATABASE_STATEMENT_TIMEOUT_MS` above 3000. Caption edits and exports set `lock_timeout` to 3 seconds and rely on it firing first.
- Startup migrations run on a separate connection with no statement timeout, because a table rebuild can be slow. Connecting is still bounded, so the API exits if PostgreSQL does not answer at startup.
- These variables are the only source of the two limits. `statement_timeout` and `query_timeout` parameters in `DATABASE_URL` are ignored, as is a `statement_timeout` inside its `options`; every other URL parameter still applies. Migrations also ignore `lock_timeout` and `idle_in_transaction_session_timeout` from the URL or the database role.
- An operation that must wait longer declares its own limits with `beginWithBudget` in `apps/api/src/infrastructure/database-pool.ts`. It sets PostgreSQL's limits and the API's own together, for one transaction, up to 60 seconds.
- Sign-out and refresh use it to wait up to 5 seconds for each lock and 6 seconds for each statement, because an open event stream can delay a revocation for longer than the default statement limit. They wait for at most two locks in turn, the account row and the stream lock, so one of them can take about 10 seconds. A sign-out that carries both an access and a refresh token runs two such transactions, one for each, and may wait 10 seconds in total. That keeps it inside the web proxy's 15 seconds unless the database is also slow to answer in other ways. Past a limit the answer is the same `503`, and the transaction that reached it revoked nothing; for the exceptions see [Revocations that cannot finish](../architecture/data-model.md#revocations-that-cannot-finish).
- Multipart upload requests use it to wait up to 10 seconds for the upload session's advisory lock, then answer `503`. If PostgreSQL stops answering during that wait, the request can take 11 seconds to fail. A completion that already holds the lock is not limited.
- Job events are published through a separate pool of two connections with fixed 250 ms limits. The workers share that code, so it is not built by the API's pool factory; in the API it takes the factory's cleaned URL.
- With tracing on (`OTEL_EXPORTER_OTLP_ENDPOINT` set), each API replica can open **two more connections**, for the [trace lookup of agent renders](../contracts/job-trace-context.md#limits-of-the-lookup). Count them against `max_connections`. Their limits are fixed at 75 ms to connect and 100 ms per statement, and reaching one never fails a request.
- `cleanup-upload-sessions.js` uses the same limits and exits nonzero when one is reached.
- `statement_timeout` is sent as a connection startup parameter. PgBouncer rejects that unless its `ignore_startup_parameters` lists `statement_timeout`; with it ignored, only the API's own limit (the statement timeout plus 500 ms) applies.
- The workers have their own limits and do not read these variables.
