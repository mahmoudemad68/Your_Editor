# Ports and adapters catalogue

Ports are interfaces owned by an inner layer. Adapters are infrastructure implementations of those ports. This catalogue records the contracts so later stories can implement them without inventing a second boundary. Nothing in this catalogue is implemented in the Sprint 1 foundation slice unless a row says the scaffold already contains a type.

The composition root of a process binds a port to an adapter. Domain and application code receive the port and do not import the adapter.

## Aggregate repositories

US-104 defines one repository interface per initial aggregate. The interfaces live in the domain module that owns the aggregate. They return domain objects and do not mention an ORM, SQL, or a migration. US-120 implements `ProjectRepository` against Postgres. The other adapters wait for their stories. The diagram and the interface list are in [data-model.md](data-model.md).

## Shared infrastructure ports

| Port             | Owner of the port                                                  | Defined in                                               | Adapter, when it exists                     | Implementing story |
| ---------------- | ------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------- | ------------------ |
| `IObjectStorage` | Shared port. Media, Assets, and Rendering own the keys they store. | Domain kernel or the consuming module's public interface | S3-compatible adapter, MinIO in development | US-122             |
| `IJobQueue`      | Jobs                                                               | Jobs module                                              | Redis + BullMQ adapter                      | US-129             |
| `ISandbox`       | Agent                                                              | Agent module                                             | Sandbox runtime                             | US-501             |
| `IAssetProvider` | Assets                                                             | Assets module                                            | Local registry, then internet providers     | US-411, US-507     |

### `IObjectStorage`

Operations the adapter must provide:

- `put(key, body, contentType, checksumSha256) → stored object`
- `get(key) → body`
- `presignPut(key, contentType, checksumSha256, expiresIn, onlyIfAbsent) → URL and required headers`
- `presignGet(key, expiresIn) → URL`
- `stat(key) → size, content type, and SHA-256 when the object exists`
- `delete(key)`

Keys are opaque strings allocated by the owning module. The adapter does not interpret module identity. The browser receives a presigned URL and never receives credentials. US-122 implements this port as `S3ObjectStorage`. Presigned URLs use `S3_PUBLIC_ENDPOINT`. API calls use `S3_ENDPOINT`.

### `IJobQueue`

Operations:

- `enqueue(job) → job id and whether the idempotency key was already present`
- `reserve(queueName) → job payload and an opaque receipt`
- `complete(receipt)`
- `fail(receipt, reason, transient)`
- `requestCancel(jobId)` and `isCancelRequested(jobId)`
- `discardQueued(jobId, queueName)` for a job that has not started
- `publishProgress(jobId, event)`
- `close()`

Payloads are JSON documents validated against a JSON Schema from `packages/schemas` before a worker runs them. The queue technology is Redis and BullMQ (ADR-004). The port does not expose BullMQ types. US-129 names the port `JobQueue` in the domain package, matching the other ports, which do not use an `I` prefix. The BullMQ adapter and the Postgres job repository live in `packages/job-queue`. The API composition root and the media worker both use that package. A request correlation id travels inside `JobEnvelope.payload`.

### `ISandbox`

Future port. Operations, recorded now so the boundary stays stable:

- `run(request) → result` inside an isolated runtime
- No host shell, no host package install, no host filesystem beyond the sandbox workspace

### `IAssetProvider`

Operations:

- `search(query) → candidates`, each with its license, source and trust level
- `fetch(candidate) → object key, digest, size, type, and whether it is still quarantined`

US-411 defines the port and `LocalAssetProvider` in the Assets module. The provider reads the registry through `AssetRepository`, which `PostgresAssetRepository` in the media worker implements. See [asset-registry.md](../contracts/asset-registry.md). A chain of providers (local, then internet, then generation) is a later Assets story. The domain sees one port.

The search by meaning (US-412) is not an operation of this port. Its port is `AssetSearch` in the Tool SDK, and `PostgresAssetSearch` implements it: the filters and the ranking are one SQL query over tables that the AI worker fills.

## Repository ports

Each aggregate has one repository port. ORM types stay in the adapter. The domain package must not import an ORM.

Names match the domain interfaces. This slice does not use an `I` prefix. A row marked later is a planned port, not an interface in the package yet.

| Port                       | Module     | Aggregate                 | In this slice |
| -------------------------- | ---------- | ------------------------- | ------------- |
| `UserRepository`           | Identity   | User                      | Yes           |
| `ProjectRepository`        | Projects   | Project                   | Yes           |
| `MediaAssetRepository`     | Media      | MediaAsset                | Yes           |
| `DerivedAssetRepository`   | Media      | DerivedAsset              | Yes           |
| `JobRepository`            | Jobs       | Job                       | Yes           |
| `RefreshSessionRepository` | Identity   | Refresh session           | Yes           |
| `AnalysisRepository`       | Analysis   | MediaAnalysis             | Later         |
| `TimelineRepository`       | Editing    | Timeline                  | Later         |
| `AgentRunRepository`       | Agent      | AgentRun                  | Later         |
| `AssetRepository`          | Assets     | Asset                     | Yes           |
| `ComponentRepository`      | Components | Component manifest record | Later         |
| `CritiqueRepository`       | Critic     | Critique                  | Later         |

Persistence mapping is an infrastructure concern. `PostgresProjectRepository` in the API infrastructure layer implements `ProjectRepository` and restores rows with `Project.restore`. `0007_identity.sql` adds `users`, `refresh_sessions`, and the `project_memberships.user_id` foreign key.

## Model ports

Owned by Agent. Adapters live in the agent worker's infrastructure layer. The domain does not import a provider SDK (ADR-006).

| Port                     | Capability                                            |
| ------------------------ | ----------------------------------------------------- |
| `IChatModel`             | Text completion for a prompt                          |
| `IToolCallingModel`      | Native tool calls that validate against a tool schema |
| `IStructuredOutputModel` | Output that validates against a JSON Schema           |
| `IVisionModel`           | Completion that accepts image input                   |

A provider adapter implements only the ports that provider can satisfy. Missing capabilities are declared, not emulated inside the domain.

## Perception ports

Owned by Analysis. Adapters live in `workers/ai-worker` infrastructure. `ISceneDetector` is not implemented yet. `IFaceTracker` has no external dependency, so its implementation is in the domain; see [face tracking](../contracts/face-tracking.md).

| Port                     | Capability                      |
| ------------------------ | ------------------------------- |
| `ITranscriber`           | Word-level transcript           |
| `IVoiceActivityDetector` | Speech segments                 |
| `IFaceDetector`          | Faces in one frame              |
| `IFaceTracker`           | Face tracks over time           |
| `ISceneDetector`         | Shot and scene boundaries       |
| `IAudioClassifier`       | Speech, music, and noise labels |

Each adapter writes its section of `MediaAnalysis`. The schema itself is a JSON Schema contract (ADR-003), generated into TypeScript and Python in US-208.

## Media processing ports

Owned by Media (inspection and derivatives) and Tools (editing commands). Implementations live in `packages/media-core`.

| Port                   | Owner | Capability                                                       |
| ---------------------- | ----- | ---------------------------------------------------------------- |
| `IMediaProbe`          | Media | Container, stream, and duration metadata                         |
| `IMediaCommandBuilder` | Tools | Build an FFmpeg argument vector. No string-built shell commands. |
| `IMediaProcessor`      | Tools | Execute a built command with a timeout and captured streams      |

`IMediaProbe` is declared in `packages/domain/src/modules/media`. The roadmap task that names `packages/media-core` as the port location is reconciled here: application code cannot import `media-core` (`application-no-outer-layers`), so the contract stays in the Media module and the FFprobe adapter stays in `packages/media-core`. The generic US-126 adapter spawns FFprobe here; the US-127 worker adapter additionally executes it through its Linux sandbox. The adapter uses an argument array with `shell: false`, a finite timeout, and `-protocol_whitelist file`. That restriction is not the hostile-media validation required by US-127.

US-126 inspection is not automatic. `CompleteMediaUpload` publishes a durable `media.inspect` job after the asset row is stored. It does not run FFprobe. `GET /projects/:projectId/media/:mediaAssetId` does not inspect either. The media worker reserves that job through `JobQueue` and completes it. `inspectMediaAsset` and `node dist/inspect.js <mediaAssetId>` remain the FFprobe entry points.

## Rendering port

Owned by Rendering.

| Port              | Capability                                        |
| ----------------- | ------------------------------------------------- |
| `IRenderStrategy` | `render(request) → output object` for one backend |

Known strategies, both later stories: Remotion (US-216, US-217) and FFmpeg (US-218). The application selects a strategy. It does not import Remotion or FFmpeg.

## Tool port

Owned by Tools. The port lives with `packages/tool-sdk`, which may depend on the domain. The domain does not depend on the SDK.

| Port           | Capability                                                      |
| -------------- | --------------------------------------------------------------- |
| `ITool`        | `start(input, context) → owned result promise + cancel/cleanup` |
| `ToolManifest` | Name, version, argument schema, permission set, cost, timeout   |

The executor denies permissions the manifest does not declare. No tool declares a shell permission. US-219/US-221 implement the registry, executor, scoped authority, durable audit repository and queue-dispatch ports in the SDK; see [adding a tool](../tool-sdk/adding-a-tool.md). Authenticated caller identity is supplied by the server; the registry never accepts model-provided code or privileges.

## Component port

Owned by Components.

| Port                | Capability                                                          |
| ------------------- | ------------------------------------------------------------------- |
| `ComponentManifest` | Name, props schema, trust level                                     |
| Component registry  | Resolve a manifest to a Remotion component inside the render worker |

The registry is a plugin. The render worker is the composition root that loads it.

## Binding rule

1. The port type is declared in the owning module (or in `packages/tool-sdk` / `packages/media-core` when the table says so).
2. The adapter is declared in an infrastructure folder or in `packages/media-core`.
3. The composition root constructs the adapter and passes it to the use case.
4. A pull request that imports an adapter from `packages/domain` or from an `application/` folder violates `domain-no-infrastructure` or `application-no-outer-layers` and must fail the architecture check.

## US-128 derivation

`DerivedAsset` retains the existing kinds and now optionally carries validated durable artifact information (legacy constructor snapshots remain restorable). The worker requires that information for persisted outputs. Migration `0010_derived_assets.sql` enforces project/source/key binding, immutable outputs and uniqueness by source/kind/parameter signature.

Worker application ports `MediaDerivativeProcessor`, `DerivativeObjects`, `DerivationRepository` and `DerivationGate` keep FFmpeg, S3 and PostgreSQL out of application/domain code. Source staging reuses `FileObjectStager`; FFmpeg outputs are private local files uploaded as streams. PostgreSQL session advisory locks coordinate workers without nested pool acquisition. Final object metadata permits recovery after object storage succeeds but a DB insert fails. See `workers/media-worker/README.md` for exact formats, v1 parameters and cancellation/reuse semantics.

Derivation remains operator-triggered. US-127 now requires durable current-policy validation; completed inspection is not validation. There is no automatic upload-to-derive path, new browser/API endpoint, Media Library UI or progress event transport in US-128.

## US-127 validation

The worker application `MediaValidator` port separates deterministic policy/verdict orchestration from native process execution. `SandboxedMediaValidator` implements byte-selected probe/decode behind an actual Linux seccomp file broker and resource limits. `media.inspect` invokes `validateMediaAsset` with the existing staging/repository ports and source advisory lock; permanent media rejection persists before terminal job failure, while infrastructure/cancellation propagate through US-129. The derivation gate checks source/policy-bound validation before reuse or processing. `MediaValidator.measurePicture` runs after a file is accepted, in the same sandbox, and returns where its picture lies on the timeline of its audio, or null; it cannot change the verdict. See `workers/media-worker/VALIDATION.md`.

The API reads parts of the extracted speech through `RangeObjectStorage.readRange` (`apps/api/src/application/speech-slice.ts`). The S3 adapter accepts only a 206 answer with exactly the range that was asked for.
