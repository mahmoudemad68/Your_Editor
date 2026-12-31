# Adding a registered tool

US-219 and US-221 own `@editagent/tool-sdk`. JSON Schema is the argument/result contract (ADR-003); the canonical `Tool` entity and UUIDv7 IDs remain in domain. This batch provides the SDK and adapters, not US-222 editing tools or an agent loop. No production media/AI/render worker operation is advertised by the controlled test worker.

## Registration

Inject a `ToolRegistry` into the composition root. Call `register(manifest, binding)`; no registry/agent switch statement changes. The same logical tool ID/name may have multiple exact semantic versions. A duplicate name/version, conflicting ID/name, unsupported capability or privilege fails at registration. There is no implicit `latest` lookup or hot replacement. Register all implementations before accepting requests.

Registration does not make a tool executable. `ToolExecutor` and `RemoteToolConsumer` refuse a tool with `denied` unless its exact name, version, permissions, effect, binding mode and arguments match its entry in `REVIEWED_TOOLS`. A composition root also calls `assertReviewedToolSurface(registry)`, so the process does not start with an unreviewed tool. See the [agent security model](../security/agent-security-model.md#adding-a-tool) for the review. An agent run can use the tool only when it also has a category in `TOOL_CATEGORIES` that the [creativity level](../security/agent-security-model.md#creativity-level) of the run allows. The names in the example below are placeholders.

`ToolManifest` schema version 1 is in `packages/schemas/src/tool-manifest.schema.json`. It includes canonical lowercase UUIDv7 `id`, namespaced `name` (for example `media.inspect`), exact `version`, bounded description, input/output schemas, permissions, capability tags, integer estimated/maximum cost in deployment-defined micro-units, a 1–600,000 ms timeout, `mutating` and named `validationRules`. One micro-unit is a budget accounting unit, not an asserted currency exchange rate.

```ts
import { ToolRegistry, type IAudioTool } from "@editagent/tool-sdk";
const registry = new ToolRegistry();
// manifest is deployment-owned configuration, never supplied by an LLM.
registry.register(manifest, { mode: "in-process", tool: audioTool });
registry.register(remoteManifest, { mode: "remote", target: "media" });
const exact = registry.lookup(manifest.name, manifest.version);
const audio = registry.discover("audio");
const functions = registry.exportFunctions();
```

`IAudioTool`, `IRenderTool`, `IVisionTool` and `ITranscriptionTool` segregate implementations by capability without importing backend framework types. An `ITool.start(input, context)` returns an owned `result` promise plus idempotent asynchronous `cancel()` and optional independent `forceStop()` escalation. Cancellation acknowledges cleanup, not merely cessation of waiting. In-process implementations are **trusted, cooperative code**; they must never block the coordinator synchronously, ignore cancellation or spawn unowned descendants. Use `IsolatedTool` with a **fixed deployment module/export** for CPU-heavy JavaScript. Its bounded-memory Worker is terminated on abort and after result/error; no module identity can come from a call, manifest or queue payload. Worker isolation is not a sandbox for arbitrary code. Native subprocess operations must remain behind their existing supervised adapters and honor the same cleanup contract.

## Schemas and export

The deliberately limited offline JSON Schema 2020-12 subset supports closed objects, bounded strings/arrays, finite numbers/integers, booleans/null, const/enum, required properties, numeric/length/item bounds and conservative patterns. No remote/local `$ref`, custom executable keywords, defaults, coercion, open object maps or arbitrary nested schema constructs. There is one exception for data that another schema describes, such as the props of a [component](../contracts/components.md): an object with `additionalProperties: true`, no `properties` and no `required`, and a `maxProperties` of at most 64. A tool that takes one has to check it in `validateInput`. Registering an unsupported schema fails before execution. JSON data is limited to 1 MiB, 100,000 nodes and depth 32; arrays reject holes/accessors, objects reject accessors/classes/prototype-shaped keys, numbers reject NaN/Infinity/unsafe magnitude and strings reject ill-formed UTF-16. AJV errors name JSON-pointer fields and violated rules, without echoing values.

`validationRules` currently supports required numeric field ordering (`start < end`) at the root input/output object. Unknown kinds, missing/optional/non-numeric fields and extra parameters fail. This cross-field constraint cannot be expressed by ordinary JSON Schema: the executor remains authoritative. An in-process tool can add `validateInput(input)` for rules that need its own data. It returns problems as a JSON pointer and a rule, never a value. The registry runs it after the schema wherever it checks an input, so a refused call is `invalid_input` and is not admitted. A rule that needs more than the input, such as the timeline, belongs into the work of the tool. There it throws `ToolInputError` with the same problems: the call has the outcome `failed` with the code `invalid_input`, and the caller gets the fields. `exportFunctions()` preserves the exact input schema in a stable provider-neutral function descriptor, plus `x-editagent` metadata containing output schema and relational rules. A provider adapter may select the standard `type`/`function` portion; it must retain the metadata for validation rather than claim model-side enforcement of cross-field rules. Function names encode namespace and exact version without truncation; registration rejects combinations exceeding the portable 64-character function-name bound. Discovery order is stable. No provider-specific structured-output restriction is silently added or discarded.

## Authority and execution

Use `ToolExecutor(registry, authority, audit, dispatcher?, maximumConcurrency?)`. Caller identity comes from authenticated server context, **never model input**; role/grants are not accepted in a call. `PostgresToolAuthority` resolves current account existence, non-deleted project membership and project/asset/timeline ownership. Owner/editor can propose commands or request rendering; viewer can read only. Admin does not imply project membership. Timeline loading is an injected authoritative domain port, not a database implementation invented for this batch.

Only `project.read`, `asset.read`, `analysis.read`, `timeline.propose`, `render.create` and `memory.write` are supported. Shell, generic host filesystem, network and asset-write grants are forbidden even when declared. These permissions authorize resource adapters; they are not an OS sandbox for trusted code. Implementations must operate only on `context.resource` and cannot trust a `projectId` from their arguments. Reauthorization occurs at execution, remote consumption and result exposure. Resource revocation cannot roll back arbitrary already-started external side effects; an adapter must use conditional/idempotent commits and cancellation before publishing them.

The executor validates input before calling any implementation, reserves the **maximum** cost atomically before admission, validates output/actual cost before success and enforces a deployment-owned instance concurrency limit (default four, configurable 1–32). A trusted deployment-owned lifetime project budget includes concurrent reservations. Success settles actual cost; failed/cancelled admitted attempts retain maximum cost unless durable evidence proves otherwise (see [Budget settlement evidence](#budget-settlement-evidence)). A new billing window/budget increase is an explicit operational decision, not a payload field. Capacity/budget denial is audited without running the tool.

Mutating output must include a bounded nonempty `commands` array. Each command is restored with canonical US-215 `parseCommand`, checked against the authoritative project's timeline and applied to immutable domain values to prove invariants and replayability. IDs must be unique within the proposal. Inserted source assets require separate ownership authorization. The SDK returns **proposals**, never updates a database timeline or original source asset. US-222 owns concrete editing implementations.

## Durable audit and query

Apply the standard API migrations, including `0013_tool_executions.sql`. `PostgresToolAuditRepository` stores schema/version, execution UUIDv7, canonical tool/version, caller/project, input SHA-256, timestamps/duration, sanitized outcome/code, cost and associated job ID. Records contain no raw inputs, outputs, stack traces, credentials or signed URLs. Rejections (including malformed identity), failure, cancellation and timeout are recorded; terminal records cannot be overwritten. Failure to write the admission record prevents execution; failure to write a terminal record prevents a success response. No console log is substituted for durability. An optional nonblocking `onRecord` observer receives the sanitized terminal record; an observational sink failure cannot change the durable outcome. Configure the injected Postgres pool with bounded connection/query/statement deadlines.

Use `executor.record(authenticatedCallerId, executionId)` or `executor.records(authenticatedCallerId, projectId, limit)` (1–100, deterministic descending timestamp/ID order). Every project-bound record lookup/list requires current project read authority, including the original caller’s denied or successful attempts. Historical execution ownership never authorizes access after membership revocation; the same authenticated session is checked again on every query. Unscoped malformed records are operator-only. Malformed/anonymous attempts are visible only through an authorized project query or the internal operator repository, not an anonymous public route. The repository itself is a trusted infrastructure port; do not expose its raw methods as unauthenticated endpoints. There is no new HTTP API in this batch. At coordinator startup call `await executor.recover()`; new admissions and authorized audit reads also reconcile bounded batches automatically. Recovery uses terminal durable Job state plus the private input/manifest binding and validated cost/output receipt. Queued/Running/Retrying jobs remain running, never guessed failed. Concurrent/repeated reconcilers use compare-and-set terminal audit settlement and one transactional reservation update, so they cannot double-charge or invoke implementations. Recovered duration ends at the durable Job terminal timestamp, not the restart timestamp. Stop intent is persisted before cancellation so an acknowledged timeout remains `timed_out`, even when the Job ends Cancelled. Jobs that Completed without a valid bound result fail closed; Failed/Cancelled jobs never become successful just because a private receipt exists. Known costs use `costBasis=actual`; when no valid cost receipt exists, `costBasis=reserved` explicitly records conservative maximum exposure rather than invented actual cost. A batch contains at most 100 terminal jobs; startup can loop while `recover().length` is nonzero. Database outages fail recovery closed and are retried after recovery; no in-memory log substitutes for durable settlement. In-process executions have no durable Job; their start marker decides recovery (see [Budget settlement evidence](#budget-settlement-evidence)). No exactly-once external execution claim.

## Remote dispatch

Inject existing US-129 `enqueueJob`/`cancelJob` functions through `ToolJobLifecycle`, a `JobRepository`, private `PostgresRemoteCallStore` and the audit repository into `QueueToolDispatcher`. No second queue implementation/state machine exists. Fixed type `tool.execute.v1`, queues `tools-media-v1`, `tools-ai-v1`, `tools-render-v1`, Project subject, execution UUID as Job ID, manifest timeout, three attempts and 50 ms exponential backoff. The stable idempotency key binds execution and manifest fingerprint. Queue payload contains only schemaVersion/executionId; private transport rows hold validated arguments and resource identity. Supply secret configuration through reviewed adapters rather than arguments; schemas for media resources must use authorized object IDs, not filesystem paths or signed URLs. Apply normal DB access controls and retention to these private rows.

A worker composition root injects a fixed target `RemoteToolConsumer` and an implementation map into `RemoteToolSupervisor`, then runs existing `runNextJob`. Inject `code => new PermanentJobError(code)` and `() => new JobCancelledError()` to preserve US-129 classification. No job payload can choose code/module/export. The consumer verifies persisted audit/call/manifest identity and hashes, authoritative Project subject, exact version/timeout/target, the reviewed tool list, authority and schema. Unimplemented operations fail explicitly. This batch proves all boundaries with a narrowly scoped real test worker; it does not register fictional production analysis/render tools.

Progress uses existing `JobQueue.publishProgress`/US-130 events, monotonic percentages and attempt identity; no parallel Redis channel. A validated result is durably stored after owned-work cleanup acknowledgment and before Job completion acknowledgment, and retry reuses it after identity/authorization checks. Failed/malformed output is never exposed. On cancellation the dispatcher requests durable queue cancellation and waits for terminal cleanup acknowledgment (bounded five-second watchdog). Unconfirmed cleanup is an error, never a successful cancellation claim. Job ledger/locks remain authoritative under retries/cancel races. Some timeout races end the queue job Failed while others are Cancelled, but the caller audit is timed_out and no result is exposed. A committed Completed job cannot be rewritten as Cancelled. After durable Cancelled, result persistence requires a Running Job and fails closed.

## Verification and risks

`pnpm --filter @editagent/tool-sdk... build`, `pnpm --filter @editagent/tool-sdk test`, and `node --test tests/integration/tool-sdk.integration.test.mjs`. The integration test starts real Postgres/Redis when service URLs are absent; production job ledger, BullMQ, event publisher/subscriber, isolated worker and durable private result/audit tables are exercised. The existing CI root integration suite includes it without a skip.

The SDK executes only reviewed, deployed implementations. Permission declarations do not make untrusted code safe. Schemas can bound JSON, but adapters must additionally enforce backend-specific resources and secret handling. Timeout can terminate owned JavaScript threads; native/child-process adapters must supply supervised cleanup rather than misuse the cooperative interface. Idempotency is at-least-once and result reuse, not universal transactional rollback of external systems. No changes to disabled-Chromium-sandbox compensating controls, US-110 gold, MediaAnalysis versions, US-202 scores, CP2 or Issues #43/#44.

## QA49 repair: cleanup failures and diagnostics

Required/additional-property diagnostics append the precise property to AJV's escaped JSON Pointer, including nested arrays. Only field locations and rule names are exposed; input values never appear.

Execution outcome and cleanup outcome are separate. Cleanup is bounded by the existing five-second watchdog, followed by one independent owned escalation (or one idempotent retry). `IsolatedTool.forceStop()` terminates that exact Worker; remote escalation requests cancellation of that exact Job and awaits its durable terminal acknowledgment. A cleanup exception never bypasses audit settlement or replaces the primary execution failure. A valid result is not published when cleanup is unconfirmed. `cleanupStatus=failed`/`cleanupCode=cleanup_unconfirmed` remains durable and queryable, even when the primary outcome is cancelled, timed_out or invalid_output. Such a record explicitly requires operator attention; it is not a claim that resources stopped. Raw adapter exceptions/causes, credentials and paths are neither returned nor stored in audit/job failure reasons. Sanitized execution ID, primary code and cleanup code support correlation with protected infrastructure logs.

Focused proof uses real PostgreSQL/BullMQ and separate coordinator processes: eleven SIGKILL stages (including an uncommitted settlement transaction), two barrier-synchronized recovering coordinators, repeat reconciliation and reservation invariance. It also injects cleanup rejection into the actual isolated Worker path, verifies forced termination, and checks member revocation/role changes using the same authenticated caller context.

## QA49 publication, deadline and cleanup recovery

Apply `0015_tool_publication_outbox.sql` before admitting Tool jobs. A database trigger commits each `tool.execute.v1` Job and its `tool_job_publications` intent atomically, using the canonical US-129 Job insertion path. Admission requires its bound private call, running audit and unexpired deadline. The outbox stores the stable Job ID and absolute deadline; the authoritative Job supplies the publication envelope. No raw executable payload or new queue protocol is introduced.

At startup run `executor.recover()` and schedule it periodically while the coordinator is serving. New admissions and authorized reads also recover. Recovery claims up to four pending publications with `FOR UPDATE SKIP LOCKED` and a one-second lease, so a crashed publisher loses its claim. Publication has a one-second observation bound; unresolved intents remain recoverable. The same BullMQ Job ID/idempotency key is reused, including after ambiguous Redis acknowledgments. Retry is at-least-once publication, not exactly-once external side effects. A recovery batch may publish work without finalizing an audit: do not use the returned terminal-record count as proof the entire outbox is drained. Continue periodic recovery until work completes or its deadline expires.

The manifest timeout now includes audit admission, authorization, publication, queue waiting and remote execution, measured from the durable audit start. The dispatcher returns owned work before Redis I/O. Stop intent and the queued/retrying Job fence are persisted in PostgreSQL before best-effort Redis cancellation. The stop repeats that fence if a Running attempt settles as Retrying while it waits, so it never needs the queue to redeliver the attempt. Deadline-expired queued work is cancelled on recovery. A stale worker save cannot resurrect a terminal Tool Job. The consumer checks the absolute deadline and polls durable stop intent independently of Redis, using its combined AbortSignal for owned inference and Redis checks. Late publication can remain in BullMQ but cannot authorize execution or successful result persistence. Cleanup grace remains bounded separately; temporary transport failures do not extend the logical execution deadline. Configure bounded PostgreSQL pool/statement deadlines; a total database outage cannot guarantee immediate durable settlement and requires recovery after database availability returns.

Private transport rows now record independent cleanup acknowledgment. Before owned work starts, the receipt is `unconfirmed`; `succeeded` or `failed` is written only from the actual cleanup result. A cleanup-note SQL error never replaces a primary `invalid_output` or changes its permanent retry classification. Terminal audit settlement uses that private acknowledgment, not an inference from Job completion. Work that never started records `not_required`. If the receipt write itself fails, `unconfirmed` remains queryable; recovery can update that field only from a subsequently acknowledged durable cleanup fact, without changing primary outcome, duration or cost. It never invents success from the absence of a process or from a terminal Job alone. If both the observer and its acknowledgment are lost, cleanup stays unconfirmed and requires independent resource verification.

Real-service fault tests: `node --test tests/integration/tool-sdk-publication-recovery.test.mjs`. They SIGKILL a separate coordinator at the PostgreSQL-commit/Redis-publication boundary, recover with concurrent fresh OS processes, pause/resume dedicated real Redis for admission timeout/cancellation/late publication, and reject cleanup writes with real PostgreSQL triggers. Existing F1–F4, authorization and isolated Worker regressions remain in `tool-sdk.integration.test.mjs`.

Fault-test infrastructure provisioning uses a separate bounded setup hook so a cold patched-image build is not charged to the fault-test budget. The fault suite retains its 90-second deadline, ten-second handshake watchdogs and 2,000 ms execution-deadline assertions (under 3,500 ms including bounded settlement). Teardown attempts every owned service and reports failures.

### Admission leases and diagnostic trust boundaries

Migration `0016_tool_admission_leases.sql` commits a non-renewable admission lease with every execution audit, before recovery, authorization or reservation. The lease binds an internal coordinator UUID, the registered execution mode and the absolute manifest deadline. PostgreSQL rejects changes to managed lease identity. Reservation and attachment check ownership, stop intent, terminal state and expiry. Job insertion/outbox creation locks that same audit and checks the deadline; an expired coordinator cannot resurrect work by completing a delayed insert.

Recovery includes job-less admissions, not only terminal Jobs. Before the deadline it leaves a legitimate admission alone; after expiry it takes a SKIP LOCKED audit claim and independently rechecks durable Job existence. A remote implementation cannot start before durable Job creation, so a proven job-less remote admission settles to `timed_out` (or its recorded cancellation), with the unused reservation reduced to zero in the same transaction. A killed recovery transaction rolls back both audit and budget changes. Repeated/concurrent recovery uses terminal CAS accounting. An existing outbox-bound Job with an interrupted historical attachment is linked only from matching durable private identity and then follows authoritative Job-state/receipt reconciliation. A cancelled Job with zero attempts, no result and `not_required` cleanup likewise proves unused exposure; other admitted failures retain conservative reserved exposure unless a validated cost receipt exists. No result is fabricated.

Expired pre-lease records are upgraded only from the deployment's trusted registered name/version and timeout, not caller input. Active pre-lease records are not changed before that declared deadline. Unknown historical implementations cannot be assumed to have had no effects: they retain conservative exposure and unconfirmed cleanup. In-process executions also retain exposure once their start marker has committed. PostgreSQL availability is required for durable settlement; recovery resumes after an outage. The lease is a deadline fence, not a heartbeat claiming that a dead process can be identified before expiry.

The terminal Tool Job SQL fence returns zero affected rows on a rejected stale snapshot, including same-status changes to attempt count, reason or update time. Both `save` and `recordCompletion` throw `JobWriteFencedError`; completion rolls back its associated attempt. The queue runner stops at that rejection and acknowledges only re-read durable terminal state, without starting work or appending a speculative attempt. Exact idempotent terminal saves remain legal. Non-Tool Job behavior is unchanged.

Job-less pre-lease admissions receive the maximum supported manifest timeout (600,000 ms), not a shorter arbitrary deadline. Migration 0017 also repairs still-running unmanaged records on databases that applied the earlier 0016 backfill; it never extends a managed lease or revives a terminal audit. Trusted registered policy can still recover a shorter legacy admission after its actual declared expiry. An unknown historical in-process implementation retains conservative cost/cleanup accounting, rather than claiming unused work or refunding unverified effects.

Run `node --test tests/integration/tool-sdk-review-fences.test.mjs` for the real PostgreSQL/Redis/BullMQ cancellation/read/save race, zero-attempt budget refund, new authorized execution, and legacy ten-minute admission regression.

Field diagnostics include trusted schema property names (escaped JSON Pointer segments) and array indices. Caller-controlled extra keys are represented by `[additional-property]` at their trusted parent path, never echoed. Input values, raw adapter errors and stacks are not included in SDK errors, audit records or record-event sinks. Trusted schema names remain actionable, including required-property diagnostics.

Run `node --test tests/integration/tool-sdk-admission-recovery.test.mjs` for real PostgreSQL/Redis/BullMQ admission SIGKILL and full-budget recovery, transaction rollback, concurrent fresh coordinators, publication/attachment fences, truthful accounting and sanitized diagnostics. The 2,000 ms logical execution deadline is unchanged; the new multi-scenario suite has its own bounded harness budget. Existing publication, cleanup, revocation, queue and schema regressions remain mandatory.

## Budget settlement evidence

Migration `0025_tool_budget_settlement.sql` (Issue 51). A reservation is settled once, in the transaction that makes its audit terminal. `PostgresToolAuditRepository.finish` and `recoverAdmissions` read the evidence under the audit row lock; the cost a caller passes for a failure is only a request. Settlement never changes the outcome or code of a failure: a job denied after revocation stays `failed`/`denied`. A late in-process success is the one outcome it can refuse (see below).

| Evidence                 | Durable proof                                                                                                                                                                    | Settled cost            | `cost_basis` |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------ |
| `remote_not_admitted`    | Remote execution without a Job                                                                                                                                                   | 0                       | `none`       |
| `remote_not_started`     | Job exists and is not Completed, no result, private cleanup receipt still `not_required`                                                                                         | 0                       | `none`       |
| `in_process_not_started` | `execution_start='not_started'`                                                                                                                                                  | 0                       | `none`       |
| `cost_receipt`           | Validated result                                                                                                                                                                 | Reported cost           | `actual`     |
| `validation_receipt`     | Job permanently failed as `invalid_input`, audit failing with the same code, exactly one start, acknowledged cleanup, no result, and a receipt for the charge bound at admission | Bound validation charge | `validation` |
| `effects_unconfirmed`    | Anything else: started work, a missing or contradictory record, any in-process row admitted before the migration                                                                 | Whole reservation       | `reserved`   |

**Start markers.** The proof of non-execution is a marker that commits before the implementation is called. A remote worker writes `unconfirmed` to `tool_remote_calls.cleanup_status`; an in-process coordinator calls `markStarted`, which sets `execution_start='started'`. PostgreSQL refuses either marker once the audit is terminal or has a stop intent. It also refuses the remote marker unless the Job is Running, and the in-process marker after the deadline. `markStarted` additionally requires the admission owner. Marker and settlement take the same audit lock, so a paused worker or coordinator cannot start work on budget that was already released. A crash after the marker but before the call keeps the whole reservation, because the two cannot be told apart later.

A committed rejection receipt closes the remote marker too. Receipt and marker are written to the same `tool_remote_calls` row, so PostgreSQL orders them: a start that commits first voids the receipt, and a receipt that commits first refuses every later start. A delivery that loses that race returns the stored rejection.

**Late success.** One database clock sample, taken in the settlement transaction after the audit lock, decides how an in-process success ends. If the audit is already terminal, that decision stands. Otherwise a persisted stop wins, then the deadline. The local clock and a cancellation that arrives while the write waits decide nothing.

| State under the lock                         | Recorded as | `finished_at_ms`                         |
| -------------------------------------------- | ----------- | ---------------------------------------- |
| Persisted cancellation                       | `cancelled` | The time of the decision                 |
| Persisted timeout                            | `timed_out` | The deadline, or the decision if earlier |
| No stop, at or past the deadline             | `timed_out` | The deadline                             |
| No stop, before the deadline                 | `succeeded` | When the result was reported             |
| Already terminal, for example after recovery | Unchanged   | Unchanged                                |

Recovery uses the same outcomes and times, and `finished_at_ms` is never before the start. Ledger `recorded_at_ms` is always the actual settlement time. A started execution that ends as `timed_out` or `cancelled` keeps its whole reservation as `effects_unconfirmed`, even if its implementation reported a lower cost. The executor emits and throws the recorded code and exposes no output or commands. Remote success is decided by the Completed Job instead.

**History.** `tool_budget_transitions` is append-only: sequence 1 is the original reservation, sequence 2 its only settlement, with the previous amount, new amount, basis and evidence. The primary key rules out a second release, and a settled reservation can no longer change. Settlements made before the migration have no history rows, and their audits and costs are not rewritten.

Run `node --test tests/integration/tool-sdk-budget-settlement.test.mjs` for the real PostgreSQL/Redis/BullMQ proof: revocation, worker and coordinator SIGKILL, concurrent recovery, stale starts, receipt and start interleavings, late completion, budget competition and the 0025 cutover. It prints `BUDGET_SETTLEMENT_COUNTS tests= pass= fail= skip=` for this file; a case that never finished counts as a skip.

### Validation charge

A validation charge replaces the full reservation when a remote tool refuses its input before doing any billable work. It is an **internal quota default, not customer billing**: it moves units in the project's lifetime budget and must not be used for invoices, purchased credits or a contractual rate without an Owner decision.

**Units.** `validationCostMicros` uses the same integer micro-units as `maximumCostMicros`. One unit is a budget accounting unit, not a currency amount. A manifest may declare it only for a remote binding, from 1 up to `maximumCostMicros`. Registration rejects zero, negative, fractional or larger values.

**Default.** For a positive full cost `F`, the media-editing tools declare `ceil(F / 10)`. Rounding up keeps the charge positive, so a rejection is never free. Another tool, or a later reviewed version, can declare a different amount in its manifest; settlement logic does not change. A tool with zero cost declares none.

| Full cost `F` | Charge | Released on an eligible rejection |
| ------------- | ------ | --------------------------------- |
| 1             | 1      | 0 (no discount)                   |
| 9             | 1      | 8                                 |
| 10            | 1      | 9                                 |
| 11            | 2      | 9                                 |
| 1000          | 100    | 900                               |

**Eligible failures.** Every condition in the `validation_receipt` row above must hold. For the shipped tools that means a source the edit cannot use, such as normalizing audio that is missing or silent. Declaring a charge asserts that the implementation throws `invalid_input` only before it publishes anything.

**Fallback.** Everything else keeps the whole reservation, even when a receipt exists: a timeout, cancellation, denial, binding mismatch or worker failure that ends the same execution, a second start, failed or unacknowledged cleanup, a tool without a declaration, or a receipt whose amount is not the bound one. For `F = 1000`, a clip rejected as silent costs 100. If access is revoked, or the deadline passes, after its receipt commits but before the Job fails, it costs 1000.

**Why an estimate.** Inspecting a source takes real worker time, so zero would let repeated bad requests run for free. The full cost would let a few unsuitable clips exhaust a shared budget. Nothing meters inspection today, so one tenth is a policy estimate and is recorded as `validation`, never `actual`. It lets a project run about ten times as many rejected attempts as a full charge would, so media limits and concurrency limits must not rely on it. Raise a tool's declared charge if its inspection approaches the cost of a full edit.

**Binding.** An execution has one price, fixed at admission. Before the Job is enqueued, admission stores the charge in the hash-bound private call, together with the identity, input hash, tool name and version, manifest fingerprint, queue and timeout. PostgreSQL refuses any later edit of that call or its hash. The worker writes the stored amount to the receipt, a constraint refuses any other amount, and settlement checks it again under the audit lock.

**After a manifest change.** A later default never reprices an execution:

- **Settled:** nothing changes.
- **Job permanently failed as `invalid_input`, with a matching receipt and no result, but not settled yet:** recovery checks the Job and audit against the stored call instead of the loaded registry. A coordinator with the old manifest, a changed one or none at all records the same `failed`/`invalid_input`, the same Job time and the stored charge.
- **Receipt committed, Job still open:** the receipt settles nothing yet. A retry on a worker with a changed manifest fails with `remote_binding_mismatch` before it starts, and the execution then keeps its whole reservation.
- **Anything else:** recovery still validates against the loaded registry.

If the stored call does not match the Job or audit, or lacks its queue or timeout, recovery reports `remote_binding_mismatch` and keeps the whole reservation. It never fills in missing terms from the current manifest.

### Deploying migration 0025

Coordinators and workers from before and after 0025 must not run together. Declaring a validation charge changes the fingerprint of every positive-cost media-editing manifest, so a call admitted by one side fails on the other with `remote_binding_mismatch`. A coordinator from before 0025 can also still settle after the migration, without writing ledger sequence 2.

The coordinators and writers are `api`, `agent-worker` and `render-worker`. `api` applies pending migrations when it starts, so starting the new `api` is what applies 0025. There is no admission switch in the application.

1. **Pause admissions.** Block edit, caption and agent requests at ingress, and stop `agent-worker` once its active runs have ended. Keep `render-worker` running.
2. **Drain.** Let queued, delayed, retrying and active tool jobs finish under the old bindings. This must return 0:

   ```sql
   SELECT count(*) FROM jobs WHERE job_type='tool.execute.v1' AND status IN ('Queued','Running','Retrying');
   ```

3. **Reconcile.** The running `render-worker` recovers abandoned executions every second. An in-process execution can be recovered only after its deadline, at most ten minutes. This must return 0:

   ```sql
   SELECT count(*) FROM tool_executions WHERE outcome='running';
   ```

4. **Stop the old writers.** Stop every old `api`, `agent-worker` and `render-worker` replica, and confirm that none can restart from the old image.
5. **Apply 0025.** Start one new `api` replica with ingress still blocked, and check that `schema_migrations` lists `0025_tool_budget_settlement.sql`.
6. **Upgrade together.** Start the remaining `api`, `agent-worker` and `render-worker` replicas from the same release, with the same `EDITAGENT_EDITING_COST_MICROS`.
7. **Verify.** This must return no rows. A row is an execution that an old coordinator settled after the migration:

   ```sql
   SELECT t.execution_id FROM tool_budget_transitions t JOIN tool_executions e ON e.id=t.execution_id
   WHERE t.sequence=1 AND e.outcome<>'running' AND NOT EXISTS (
     SELECT 1 FROM tool_budget_transitions s WHERE s.execution_id=t.execution_id AND s.sequence=2);
   ```

8. **Reopen admissions.** Unblock ingress, then check that the first edit succeeds and has ledger sequences 1 and 2.

If the drain cannot finish, do not deploy. An undrained job fails closed rather than running under the wrong binding: it is released if it never started and keeps its whole reservation if it did. Changing `EDITAGENT_EDITING_COST_MICROS` later also changes the fingerprints, so drain and restart coordinators and workers together for that as well.

**Older rows.** The migration opens ledger history only for executions that are still running. An execution that was already terminal keeps its charge, because its original reservation may be lost; 0025 neither refunds it nor invents history. Releasing such a hold needs its own audited decision.
