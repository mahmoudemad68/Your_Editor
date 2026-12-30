# Domain model and ER design

US-104 records the initial domain model. US-120 adds the Project and ProjectMembership migration in `apps/api/migrations`. US-118 adds `users`, `refresh_sessions`, and the `project_memberships.user_id` foreign key in `0007_identity.sql`. Later stories own the other adapters.

The domain package holds entities, value objects, invariants, and repository interfaces. It does not import an ORM, a database driver, or infrastructure. No ORM product is selected here. When a story adds a repository, the mapping lives in that story's infrastructure adapter and the domain interface stays free of column decorators.

Audit columns are wall-clock instants: integer Unix epoch milliseconds. They are not media time. Timeline positions and clip boundaries are integer microseconds (ADR-008). Identifiers are UUIDv7. The domain validates that version nibble. A UUID column in a later migration is a storage choice, not a domain type.

`Project.updatedAt` is that audit instant. The Project table also stores `revision`, a persistence concurrency token that increments on every successful write. It is not wall-clock time, media time, or a field on the Project aggregate. HTTP responses do not include it.

US-122 migrates the MediaAsset upload columns: storage key, display filename, MIME type, byte size, SHA-256, and upload state `uploaded`. The storage key is `projects/<projectId>/media/sha256/<sha256>`. The display filename is metadata and is not part of that key. US-126 adds inspection columns in `0003_media_probe_metadata.sql`. Duration stays null after upload and is set, in integer microseconds, only when inspection succeeds. Inspection status is `pending`, `completed`, or `failed`. It is not the US-127 validation state. `0004_media_inspection_revision.sql` adds `inspection_revision`, a persistence concurrency token that starts at zero and increments on each successful inspection write. It is not media time, not `updated_at`, and not a field on the MediaAsset aggregate. HTTP responses do not include it.

## What this slice implements

These aggregates have one repository interface each, in the owning module:

| Aggregate    | Repository               | Module   | Soft delete                               |
| ------------ | ------------------------ | -------- | ----------------------------------------- |
| User         | `UserRepository`         | Identity | No. Credentials are argon2id hashes.      |
| Project      | `ProjectRepository`      | Projects | Yes. `deletedAt` set by `deleteProject`.  |
| MediaAsset   | `MediaAssetRepository`   | Media    | No in this slice.                         |
| DerivedAsset | `DerivedAssetRepository` | Media    | No. A DerivedAsset is not a MediaAsset.   |
| Job          | `JobRepository`          | Jobs     | No. The queue and transitions are US-129. |
| Asset        | `AssetRepository`        | Assets   | No. Rows are immutable (US-411).          |

`ProjectMembership` is an entity inside the Project aggregate, not a second aggregate and not a second repository. A normal listing excludes Projects whose `deletedAt` is set. There is no archive operation.

`Video`, `Audio`, and `Image` are subclasses of `MediaAsset`. The discriminator is `kind`. An unknown kind is rejected. A duration, when present, is an integer number of microseconds and must be <= 1,800,000,000.

A Job stores a `JobSubject` that names a Project, MediaAsset, or DerivedAsset identifier. It does not embed that aggregate. Jobs does not own the result.

Creating a Project takes the authenticated User id and records exactly one Owner membership in that operation. Membership roles are `owner`, `editor`, and `viewer`. Only an Owner grants or revokes membership. `grantMembership` checks the role at runtime. `admin` is an Identity operator role on `User`. It is not a membership role and it does not grant Project access.

`User.restore`, `Project.restore`, `MediaAsset.restore`, `DerivedAsset.restore`, and `Job.restore` rebuild a persisted snapshot. They validate identifiers, roles, kinds, durations, and timestamps. They do not replay `create`, membership commands, or deletion. Platform preset and target duration are future Project settings and are not part of this aggregate.

## Sprint 1 and Sprint 2 persistence plan

Project and ProjectMembership are migrated by US-120. Columns marked **planned** are the durable shape later stories will map. They are not fields on the domain classes in this pull request, except where a class already stores that fact (`kind`, `duration`, membership, soft delete, job status and subject).

Platform preset and target duration are future Project settings (later product stories). They are not implemented here.

```mermaid
erDiagram
  User ||--o{ ProjectMembership : "holds"
  User ||--o{ RefreshSession : "rotates"
  Project ||--|{ ProjectMembership : "contains"
  Project ||--o{ MediaAsset : "owns"
  Project ||--o{ UploadSession : "starts"
  User ||--o{ UploadSession : "initiates"
  UploadSession |o--o| MediaAsset : "completes into"
  UploadSession ||--o{ UploadPart : "records"
  MediaAsset ||--o{ DerivedAsset : "yields"
  Project ||--o{ Job : "may be the subject"
  MediaAsset ||--o{ Job : "may be the subject"
  DerivedAsset ||--o{ Job : "may be the subject"
  Job ||--o{ JobAttempt : "records"

  User {
    uuidv7 id PK
    string email UK
    string passwordHash "argon2id"
    string operatorRole "admin or null"
    bigint createdAt
    bigint updatedAt
  }

  RefreshSession {
    uuidv7 id PK
    uuidv7 userId FK
    string secretHash "not the raw token"
    uuidv7 rotatedFromId FK "nullable"
    bigint expiresAt
    bigint revokedAt "null while active"
    bigint createdAt
  }

  Project {
    uuidv7 id PK
    string name
    bigint createdAt
    bigint updatedAt
    bigint deletedAt "null while listed"
    bigint revision "persistence token, not audit time"
  }

  ProjectMembership {
    uuidv7 projectId PK_FK
    uuidv7 userId PK_FK
    string role "owner editor or viewer"
    bigint createdAt
  }

  MediaAsset {
    uuidv7 id PK
    uuidv7 projectId FK
    string kind "video audio or image"
    string storageKey "planned server key not the filename"
    string displayFilename "planned metadata only"
    string mimeType "planned"
    bigint byteSize "planned"
    string uploadState "planned"
    string container "null until inspection"
    string videoCodec "null when unknown"
    string audioCodec "null when unknown"
    int width "stored width"
    int height "stored height"
    int displayWidth "rotation-oriented"
    int displayHeight "rotation-oriented"
    int rotation "0 90 180 270 or null"
    bigint frameRateNumerator "null when unknown"
    bigint frameRateDenominator "null when unknown"
    string frameRateMode "constant variable unknown or null"
    bigint duration "microseconds or null"
    string colorSpace "null when unreported"
    int audioChannels "null when unreported"
    int sampleRate "null when unreported"
    jsonb streams "video and audio streams or null, picture timing on the first video"
    string inspectionStatus "pending completed or failed"
    string inspectionError "safe code or null"
    bigint inspectionRevision "persistence token, not audit time"
    string validationStatus "pending | validated | rejected"
    string rejection "planned structured reason"
    bigint createdAt
    bigint updatedAt
  }

  UploadSession {
    uuidv7 id PK
    uuidv7 projectId FK
    uuidv7 userId FK
    uuidv7 mediaAssetId FK "nullable until complete"
    string storageKey
    string multipartUploadId
    string status
    int completedPartCount "derived cache only, not the source of truth"
    bigint expiresAt
    bigint createdAt
    bigint updatedAt
  }

  UploadPart {
    uuidv7 uploadSessionId PK_FK
    int partNumber PK
    string etag
    bigint byteSize
    string checksum "nullable provider checksum"
    bigint completedAt
  }

  DerivedAsset {
    uuidv7 id PK
    uuidv7 mediaAssetId FK
    string kind "proxy extracted-audio or thumbnail"
    string storageKey "planned"
    string parameterSignature "planned idempotent reuse"
    bigint createdAt
    bigint updatedAt
  }

  Job {
    uuidv7 id PK
    string queueName
    string jobType
    string idempotencyKey UK
    string status
    string subjectKind
    uuidv7 subjectId
    json payload
    int timeoutMs
    int maxAttempts
    int attemptCount
    string failureReason "nullable"
    bigint createdAt
    bigint updatedAt
  }

  JobAttempt {
    uuidv7 id PK
    uuidv7 jobId FK
    int attemptNumber
    string status
    string reason "nullable"
    bigint startedAt
    bigint finishedAt "nullable"
  }

  JobDeadLetter {
    uuidv7 jobId PK_FK
    string reason
    json envelope
    bigint createdAt
  }
```

`Video`, `Audio`, and `Image` are not separate tables. They are the `kind` discriminator on `MediaAsset`.

`RefreshSession` is the persisted refresh/rotation record for US-118. An access JWT is not stored. `secretHash` is the stored secret, not the token the browser holds. `revokedAt` and `rotatedFromId` are the revocation and rotation state. `expiresAt` is the session expiry. Consuming a refresh token revokes that row and inserts its replacement in one transaction, so one presented token cannot create two active sessions. A wrong password increments `failed_login_count` with one conditional update.

An access JWT lives for at most 15 minutes and names the refresh session it was issued for in its `sid` claim. Request authentication verifies the signature and expiry, then reads PostgreSQL to check that the session is live, on every request and with no cache, so all API instances agree:

- **Rotation** keeps earlier access tokens usable until they expire. The check follows `rotatedFromId` from the named session to its current replacement, for at most 64 rotations. `0026_refresh_session_lineage.sql` indexes that link.
- **Sign-out** revokes the session and its replacements, so every access token issued for them is refused with 401 from the next request. Other sessions of the account stay signed in. The verified access token or the refresh token is enough to end the session. If the store cannot record the revocation, sign-out fails and keeps the cookies, so the client can retry.
- **Refresh reuse** revokes every session of the account, and so also ends its access tokens.
- **Open SSE streams** repeat the same check before each event, ordered against sign-out as described below. See [AgentRun](../contracts/agent-runs.md) and [JobEvent](../contracts/job-events.md).
- **Tokens without `sid`**, issued before this rule, are refused with 401. The client refreshes once with its refresh cookie and continues. During a rolling deployment, older instances still issue such tokens and do not apply the check, so sign-out is immediate only when no older instance is left.
- **Store failure** answers 503 on routes that need a signed-in user. It is not reported as signed out.

Already issued presigned object-storage URLs are separate, short-lived grants. Sign-out does not revoke them.

### Sign-out and open streams

**Guarantee:** after a revocation commits, no API instance passes a protected SSE event of that session to its response. Sign-out reports success only after that commit.

A plain check cannot give this, because its answer describes the database as it was when the query started. `writeWhileLive` therefore uses a PostgreSQL advisory lock per account:

1. A stream takes the lock shared, checks the session in a second statement, passes the event to the response in the same event-loop turn, and commits.
2. Every revocation (sign-out, refresh reuse, revoke all) takes the lock exclusively before it changes a row. It waits for writes that passed their check. Later writes wait for its commit and then see it.

The lock is held for the check and the call to `write`, not while a slow client drains. Rotation does not take it. The waits are bounded:

- PostgreSQL allows a stream 1.5 seconds for the lock and 1.5 seconds for the check. The stream itself gives up after 2 seconds in total and closes without writing.
- PostgreSQL drops the lock of a stream that goes silent after 2.5 seconds. That stream refuses to write once 1.5 seconds have passed since it got the lock.
- A revocation waits at most 5 seconds for each lock it needs: the account row, then this lock. If a wait runs out, or one statement takes longer than 6 seconds, the request gets `503`, no session changes and the client can retry. See [Revocations that cannot finish](#revocations-that-cannot-finish).

Limits: if PostgreSQL restarts or an operator ends the stream's connection between its check and its write, that one event can still be written. The same applies if the API process is suspended in the instant between its last clock check and the write. An older API instance that does not take the lock is not ordered, so the guarantee starts when the last one stops.

### Revocations that cannot finish

Sign-out and refresh fail closed. A revocation is one transaction over the whole lineage (sign-out) or the whole account (refresh reuse), so an expired wait changes no row:

| Request                             | Answer                                    | Afterwards                                                                                                                                              |
| ----------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /auth/logout`                 | `503` problem response, no cookies change | The session is still signed in. Its access token works, its refresh token still rotates, and repeating the sign-out ends it.                            |
| `POST /auth/refresh`, token reused  | `503` problem response, no cookies change | Nothing is revoked yet. The reused token stays consumed, so presenting it again is detected again: it gets `401` and every session of the account ends. |
| `POST /auth/refresh`, current token | `503` problem response, no cookies change | The token is not consumed and can be presented again.                                                                                                   |

Two cases can end a session and still answer `503`. Repeating the sign-out is safe in both:

- A sign-out ends the access token's session and then the refresh token's, in two transactions. They are normally the same session. If only the second one times out, the first has already taken effect. Both share one time limit, so a slow first one leaves the second less time. The repeated sign-out has the whole limit again for the session that is left.
- If the connection is lost, or the database stops answering, during a commit, the change may be stored. A refresh token whose rotation was stored that way counts as reused when it is presented again. Once the commit is confirmed, the answer needs no further query, so a busy database cannot turn a stored rotation into a `503`.

The body is the same as for any database timeout and names neither the lock nor the session. The limits do not follow `DATABASE_STATEMENT_TIMEOUT_MS`; see [API behaviour while PostgreSQL is unavailable](../release/README.md#api-behaviour-while-postgresql-is-unavailable).

`UploadSession` stores the overall multipart upload for US-123: who started it, the server storage key, the provider upload id, status, and expiry. `UploadPart` stores each successful part. The key is `(uploadSessionId, partNumber)`. `etag` is what completion must send back, in part-number order. A failed part is simply absent, so parts 1, 2, and 4 can be stored while part 3 is not. A reload reads those rows and does not resend them. `completedPartCount` may be cached for display. It is not the source of truth. US-123 implements the multipart API with immutable source metadata, 16 MiB parts, a 24-hour expiry and streamed whole-file SHA-256 verification. See `docs/operations/seaweedfs-object-storage.md` for cleanup scheduling.

`Job`, `JobAttempt`, and `JobDeadLetter` are the Postgres history for US-129. Redis holds the BullMQ message. These rows are the record that survives a Redis flush. `0005_jobs.sql` creates them. US-130 progress fan-out is Redis pub/sub and does not add a table.

`inspect_publication_outbox` in `0006_inspect_publication_outbox.sql` is the durable intent to publish one `media.inspect` job for an uploaded MediaAsset. The asset row and the intent commit in one transaction, so a stored asset is not left without a recoverable publication. A dispatcher leases due rows with `FOR UPDATE SKIP LOCKED` and delivers them through the existing `publishMediaInspectJob` path. Delivery is at-least-once. A crash after Redis accepts the message is recovered by republishing the same job id, which the job idempotency key already treats as one logical job. The row is marked delivered only after that publication returns, or when that job is already terminal. Transient failures stay pending with bounded backoff and an error history.

`trace_parent` on `jobs`, `agent_runs` and `inspect_publication_outbox` (`0042_trace_context.sql`) is the W3C `traceparent` that was active when the row was created, or null while tracing is off. A loop that publishes the row later continues that trace. It is [telemetry only](../contracts/job-trace-context.md).

`Asset` is the shared asset registry of US-411. It belongs to no Project and has no foreign key. `0035_assets.sql` requires a license and a source on every row, allows one row per content SHA-256, and rejects updates. `0039_asset_license_rules.sql` refuses more license names and URLs for new rows and leaves earlier rows readable. See [asset-registry.md](../contracts/asset-registry.md).

`0040_asset_search.sql` adds the tables of the search by meaning (US-412): `asset_frames` and `asset_embeddings` belong to an `Asset` and are deleted with it, and `asset_search_queries` holds the text of a running search of a Project until it is embedded. None of them is an aggregate. They need the `vector` type of pgvector.

## Sprint 1 and Sprint 2 traceability

| Story                                 | Persistence                                                                                                                      |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| US-101 SRS                            | No application table.                                                                                                            |
| US-102 Glossary and journeys          | No application table.                                                                                                            |
| US-103 Architecture                   | No application table.                                                                                                            |
| US-104 Domain model                   | This document. Classes and repository interfaces only.                                                                           |
| US-105 ASR spike                      | No application table. Research record.                                                                                           |
| US-106 Render spike                   | No application table. Research record.                                                                                           |
| US-107 LLM spike                      | No application table. Research record.                                                                                           |
| US-108 Risk and threat model          | No application table.                                                                                                            |
| US-109 Backlog                        | No application table.                                                                                                            |
| US-110 Evaluation dataset             | No product table. Licensed files and a manifest, not a runtime aggregate.                                                        |
| US-111 Monorepo                       | No application table.                                                                                                            |
| US-112 CI                             | No application table.                                                                                                            |
| US-113 Supply chain and image publish | No application table.                                                                                                            |
| US-114 Compose                        | No application table.                                                                                                            |
| US-115 Logging and health             | No application table. Logs are not these rows.                                                                                   |
| US-116 Test harness                   | No application table.                                                                                                            |
| US-117 Walking-skeleton E2E           | No new table. Uses Project and MediaAsset once those stories exist.                                                              |
| US-118 Authentication                 | `User.email`, `User.passwordHash`, and `RefreshSession`.                                                                         |
| US-119 Web sign-in                    | Reuses `User` and `RefreshSession`.                                                                                              |
| US-120 Project CRUD                   | `Project` and `ProjectMembership`.                                                                                               |
| US-121 Dashboard                      | Reuses `Project`.                                                                                                                |
| US-122 Direct upload                  | `MediaAsset` storage key, display filename, MIME, size, upload state.                                                            |
| US-123 Resumable upload               | `UploadSession` for the upload, `UploadPart` for each completed part number and ETag.                                            |
| US-124 Upload page                    | Reuses `MediaAsset`.                                                                                                             |
| US-125 Media library                  | Reuses `MediaAsset` and `DerivedAsset`.                                                                                          |
| US-126 Technical metadata             | `media_assets` inspection columns in `0003_media_probe_metadata.sql`. Duration is integer microseconds after a successful probe. |
| US-127 Validation                     | `MediaAsset.validationState` and `rejection`.                                                                                    |
| US-128 Proxies and thumbnails         | `DerivedAsset` storage key and parameter signature.                                                                              |
| US-129 Job queue and history          | `jobs`, `job_attempts`, and `job_dead_letters` in `0005_jobs.sql`. Redis is the broker, not the record.                          |
| US-130 Live progress                  | No table. Redis pub/sub.                                                                                                         |
| US-131 Progress UI                    | Reuses `Job` and `JobAttempt`.                                                                                                   |

## Canonical names reserved for later stories

US-102 requires these spellings as domain class names. The classes exist so the glossary is not renamed. Their behavior and tables arrive with the stories that own them. This slice does not add repositories or migrations for them.

```mermaid
erDiagram
  Project ||--o| BrandKit : "scopes"
  Project ||--o{ Timeline : "owns later"
  Project ||--o{ AgentRun : "owns later"
  Project ||--o{ Critique : "scopes later"
  Timeline ||--|{ Track : "contains later"
  Track ||--o{ Clip : "places later"
  Clip ||--o{ Effect : "attaches later"
  Tool ||--o{ Effect : "may create later"
  Component ||--o{ Effect : "may draw later"
```

`CreativeMemory` has a table since US-409: `project_creative_memory` in `0036_project_creative_memory.sql`, one row for each revision of the [style memory](../contracts/creative-memory.md) of a project. `Timeline` and `AgentRun` have tables too. The reserved `CreativeMemory` class of the agent module is not used for it.

`Clip` in-point and out-point are integer microseconds. A float is rejected by the time kernel.

## Repository boundary

| Port                     | Defined in                              | Adapter story |
| ------------------------ | --------------------------------------- | ------------- |
| `UserRepository`         | `packages/domain/src/modules/identity/` | US-118        |
| `ProjectRepository`      | `packages/domain/src/modules/projects/` | US-120        |
| `MediaAssetRepository`   | `packages/domain/src/modules/media/`    | US-122        |
| `DerivedAssetRepository` | `packages/domain/src/modules/media/`    | US-128        |
| `JobRepository`          | `packages/domain/src/modules/jobs/`     | US-129        |

`IJobQueue` remains the queue port from the ports catalogue. It is not the Job repository. US-129 implements it as `BullMqJobQueue` in the media worker and as the BullMQ Python client in the AI worker. `IObjectStorage` remains the byte port.

## US-127 durable validation

Migration `0011_media_validation.sql` adds validation status, policy SHA-256, source SHA-256, checked-at time and a stable rejection code to MediaAsset. Shape and audit constraints bind a validated verdict to completed technical inspection and the uploaded source. Missing historical verdicts default to pending. Safe rejection messages are fixed domain mappings, never probe/decode output. Inspection revision CAS and the worker source advisory lock protect revalidation; technical reinspection invalidates trust until the validated workflow succeeds again.
