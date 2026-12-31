# US-301 / US-305 — controlled provider and editing loop

Issue [#87](https://github.com/mahmoudemad68/Your_Editor/issues/87) is one integrated
development batch. This document records its design and risk matrix; executable
qualification and exact-head receipts must establish implementation claims.

## Scope and dependency boundary

By default production API admission and the agent worker are infrastructure-only:
`PLANNER_NOT_CONFIGURED`, without a request to any provider. An operator can turn on one
planner, Claude, with typed settings that the API and the agent worker check when they start.
See [The configured planner](#the-configured-planner). No request body, provider URL in the
environment, replay flag or tool payload enables planning or chooses its endpoint. A separately
invoked controlled replay worker exercises the same queue, PostgreSQL, context and tool
execution path in isolated non-production qualification. This contract authorizes no
deployment: the [release hold](../release/README.md) still governs it, and turning the planner on
is a decision of the Owner.

The executable scope is original-source observation, validated trim, split and
range-removal plans (US-309, see "Range removal" below), highlight plans (US-307, see
"Highlight runs" below), fenced timeline command effects, existing render-job
orchestration and verified MP4 output. Full US-305 AC1 (remove silences and add captions)
remains `NOT_MET_DEPENDENCY`: US-312/313 and US-223 are unavailable. US-309 adds the
removal of filler, repetition and explicit ranges, not of silence. CP1 remains
NOT_VERIFIED, CP2 NOT_MET and Tiny Arabic NOT_QUALIFIED. Unsupported requested
capabilities must stop explicitly before effects; they are not silently substituted.

## As-built reuse and implementation gap

Reuse `PostgresAgentRuns` and BullMQ outbox/delivery, five-second leases, generation
and membership fences, `beginStep`/`finishStep`, immutable original Timeline,
`PostgresAgentContextSource`, pinned `PromptRegistry`, canonical trim, split and
remove-ranges manifests,
stable ToolExecutor identities, existing render service, authenticated audit/SSE and
paginated command export. Provider ports, protocol adapters, bounded planning,
provider receipts and render integration are new in this batch.

## Design and risk matrix

| Area                 | Design / invariant                                                                                                                         | Required qualification                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Provider interface   | Segregated chat, tools, structured and vision ports; declared capabilities and versioned model/config/pricing provenance                   | Same supported-subset conformance for OpenAI-compatible, native Anthropic and deterministic replay |
| HTTP boundary        | Trusted endpoint allowlist, no caller URL, redirects refused, bounded body/deadline/retries; no network execution of model tools           | Local fake HTTP servers, SSRF/redirect/oversize/429/5xx/abort controls                             |
| Usage                | Distinguish provider-reported tokens, synthetic replay, estimates and unknown outcomes; never invent billed cost                           | Per-call durable receipts and exhaustion/adversarial cases                                         |
| Plan authority       | Strict versioned EditPlan, bound project/source/media/tool versions and dependency order; model data never grants authority                | Malformed, unavailable, foreign, injected and stale proposals reject                               |
| Durable effects      | Existing guarded ToolExecutor receipt and atomic Timeline/checkpoint transaction; uncertain intents fail closed                            | SIGKILL, duplicate delivery, revoked membership, cancellation and lease races                      |
| Contract evolution   | Additive migration and versioned controlled-loop views/events; historical v1 receipts remain unchanged, including factual no-LLM decisions | v1/vNext parsing, authorized audit/SSE/export replay and API compatibility                         |
| Bounded loop         | Observe, plan, execute, render, validate actual output; bounded safe feedback and typed stop reasons                                       | Real PG/Redis/Tool SDK, retry/iteration/tool/token/cost/deadline controls                          |
| Render               | Trusted worker orchestration invokes existing rendering boundary; model has no render/storage/shell authority                              | Actual H.264/AAC file, frame/duration/audio checks and browser/API roundtrip                       |
| Production isolation | Normal worker and API compose no planner unless the operator configured one                                                                | Packaged-image and production-denial regressions                                                   |
| Evidence             | Offline protocol/replay tests are not live model qualification; current prompts/outputs never logged or exported                           | Sanitized exact-head CI, Walking Skeleton and Supply Chain, file/hash inventory                    |

Owner and Security Reviewer were one person for the prior six-fingerprint exception;
that policy is unchanged. Two distinct actual security-sensitive GitHub approving
reviews and later Owner merge authorization remain separate. No QA branch, held
file, original model/gold or graduation package belongs in this change.

## Protocol sources

- [OpenAI-compatible Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
- [Anthropic native Messages](https://platform.claude.com/docs/en/api/messages/create)
- [Ollama's OpenAI compatibility subset](https://docs.ollama.com/api/openai-compatibility)

Adapter conformance must validate actual wire serialization and parsing against
local servers. Unsupported model features fail explicitly. Current provider pricing,
live accuracy, hosted availability and CP1 are not established by offline tests.

Trusted transport configuration selects `openAiOutputLimitField`: the hosted
default is `max_completion_tokens`; `max_tokens` supports compatible backends
that document that spelling, including Ollama. Tests verify either field is sent
with the exact bounded value, never both. This is protocol compatibility testing,
not qualification of any downloaded model or live backend. Receipts include the
configuration version and a hash of endpoint/admission/dialect configuration;
the secret callback and its value are excluded. Replay has a null transport hash.

## Implemented contracts and execution

`provider.ts` defines four independent ports. The loop needs only structured output
and tool calls. `configuredHttpProvider` selects either protocol using trusted
configuration; model JSON cannot supply endpoints or credentials. HTTP connections
resolve an explicitly allowed origin to an explicitly allowed literal address and
pin that address for dispatch, preserving TLS hostname validation. Redirects are
rejected. Only 429/503 responses permit at most three attempts, with jitter and a
bounded Retry-After delay. Unknown network outcomes are not retried. Concurrent
calls share admission spacing; every attempt reserves tokens and estimated cost.
Responses, retries, input/output, deadline and abort are bounded. Only inline bounded
PNG/JPEG vision data are accepted. Capability declarations are operator claims or
offline fixtures, never measured model qualification.

Usage distinguishes provider-reported counts, offline HTTP counts, replay counts,
and unavailable counts. Anthropic input accounting includes reported cache-read and
cache-creation tokens. Actual billed cost is always null; versioned operator prices
and conservative UTF-8-byte token estimates are labelled estimates. Replay duration
zero is synthetic. Request/provider IDs are hashed. Raw responses, prompts, session
cookies and keys are absent from public events and reports.

Every admitted model call carries its configured provider/model/version/profile,
including failed and unconfirmed calls. A missing provider receipt has unavailable
usage, not zero or not-applicable usage.

Each call reserves tokens and cost before it is sent. When the receipt reports more tokens than the
call reserved, or a higher cost at the prices of the run, the reply is not used and the run stops
with `TOKEN_BUDGET` or `COST_BUDGET`. The tokens come first, and usage of exactly the reservation is
within it. This holds for an invalid reply too, so an overrun never leads to a repair. The audit
record of the call then has `budgetStop` with that reason next to the receipt and the real outcome
of the reply. The record, its event and the missing reply are written in one transaction before the
run stops, and no lookup returns the reply. The call is charged once.

An HTTP adapter first checks who answered (envelope and configured model) and the usage counters, and
builds the receipt from them. Only then does it apply the rules for canonical JSON to the answer and
read the finish reason, the tool and the content. An answer that is cut off, refused, calls the wrong
tool, has a broken form or holds a value that is not allowed, such as a number outside the safe range,
therefore fails with its receipt, and the rule above applies to it. Usage is never taken from the text of an answer, from
another model or from counters that are not whole numbers from 0 to 10,000,000.

A failed answer gets a repair only when its receipt shows both counters and they are within the
reservation. Without that proof the call may have cost anything: its full reservation stays charged
once, no usage and no overrun is claimed, nothing more is sent, and the run stops with
`PROVIDER_INVALID_RESPONSE`. The stored failure without counters is the durable sign of that, so a
restarted run stops in the same way, also on a call of an older build. A valid answer without
usage is still used, and its reservation stays charged.

Paired intent/result server timestamps
retain the runtime interval when no provider latency receipt exists. The configured
identity does not assert that an unknown-outcome request reached that provider.

`EditPlan@1.0.0` binds the original Timeline hash, project, source media intervals,
reviewed tool manifest hashes, sequential dependencies and pinned prompt/context
hashes. Validation uses pure domain commands and exact frame coordinates. Existing
trim/split tools preserve composition duration; a request to resize it fails with
`CAPABILITY_UNAVAILABLE`. Only range-removal and highlight runs change the
duration. No model has render, storage, shell or network authority.

### Creativity levels (US-410)

`creator.creativity` in the stored configuration decides which tools a run can have. The
[security model](../security/agent-security-model.md#creativity-level) has the table and says where it
is enforced. A run whose required capabilities go beyond its level stops with
`CAPABILITY_UNAVAILABLE` before a model call.

Each level also has its own prompt, under the same version as the base prompt:

| Base prompt             | Conservative                         | Balanced        | Creative                         |
| ----------------------- | ------------------------------------ | --------------- | -------------------------------- |
| `agent-plan@1.0.0`      | `agent-plan-conservative@1.0.0`      | The base prompt | `agent-plan-creative@1.0.0`      |
| `agent-plan@1.1.0`      | `agent-plan-conservative@1.1.0`      | The base prompt | `agent-plan-creative@1.1.0`      |
| `highlight-score@1.0.0` | `highlight-score-conservative@1.0.0` | The base prompt | `highlight-score-creative@1.0.0` |
| `short-form@1.2.0`      | None. Such a run is refused.         | The base prompt | `short-form-creative@1.2.0`      |
| `revise-timeline@1.0.0` | `revise-timeline-conservative@1.0.0` | The base prompt | `revise-timeline-creative@1.0.0` |

A variant is the text of the base prompt plus the rules of its level, and it accepts only that
level. A new version of a base prompt needs the same version of its variants. The pinned prompt is
part of the frozen context, so a Conservative or Creative run whose context was frozen before this
change stops with `PLAN_INVALID` when it is resumed. The same happens to a short-form run whose context
was frozen with version 1.0.0, which did not know the warnings of the creative memory, or 1.1.0, which
read the platform and the length in the text. A context
that was frozen under another [sanitation policy](agent-context.md#sanitation-policy) stops every kind
of run in the same way.

### Range removal (US-309)

A run whose stored configuration has the `remove_ranges` capability uses
`EditPlan@1.2.0` and prompt `agent-plan@1.1.0`. Trim and split runs keep plan and prompt
1.0.0, highlight runs use `EditPlan@1.1.0`, and each format is refused in a run of another
kind. Version 1.2.0 extends 1.0.0 with one step, `editing.remove-ranges@1.0.0`:

| Field           | Meaning                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `clipId`        | The clip to cut                                                                                          |
| `ranges`        | 1 to 100 half-open ranges in **source** microseconds, each labelled `filler`, `repetition` or `explicit` |
| `minimumClipUs` | Shortest piece the cuts may leave, 100,000 to 10,000,000                                                 |

The label `silence` also parses, only so that it gets its own refusal. The model
cannot send padding or evidence hashes. The loop has no transcript reader yet, so its
cuts do not snap to words.

Validation plans the same cuts as the tool and applies them to a copy of the Timeline:

- **Order.** Trim and split steps come before every removal, because their times use
  the original Timeline.
- **Coverage.** Each range lies inside a declared segment. A range that the tool would
  skip makes the plan invalid.
- **Duration.** A cut starts on a frame and lasts a whole number of exact steps of the
  frame rate: one frame at 25 and 50 fps, three at 24, 30 and 60 fps and their 1001
  variants. It can therefore be shorter than the requested range by up to one frame
  plus one step. `targetDurationUs` may lie anywhere from the original duration minus
  the requested ranges up to the duration that the cuts really leave, with one more
  frame per cut at either end for the model's own rounding.
- **Silence.** CP2 is `NOT_MET`, so silence is refused under any label. The check uses
  the merged cuts and needs a measured audio section from the qualified analyzer in the
  frozen context. Without that evidence the run stops with `ANALYSIS_UNAVAILABLE`; for
  detected silence it stops with `CAPABILITY_UNAVAILABLE`. Neither is retried. The
  [security model](../security/agent-security-model.md#range-removal) lists the
  conditions.

A committed removal is one `RemoveRanges` command with one undo. It stores every cut
with the requested ranges behind it. `remove_silences` still stops the run before a
model call.

Migration `0023_agent_planning.sql` adds private immutable configuration, frozen
context, validated plan and model-call ledgers. Original observations are frozen
once; current authorization is checked again after recovery and at each operation.
AgentRun/Event/Audit/Export 1.1 are additive unions. Historical 1.0 records, including
`decision=no_llm`, remain byte-for-byte historical facts. Public admission is
unchanged and rejects plan/provider fields. Controlled receipts disclose synthetic
usage; private validated proposals and creator text are not exported.

`checkpoint` counts committed tool effects; 1.1 `planning.toolAttempts` counts all
admitted proposals. Only a confirmed failed/rejected SDK receipt with confirmed
cleanup can produce bounded feedback and a new receipt. Successful or uncertain
effects never qualify for retry. Source Timeline plus step checkpoint commit
atomically. Pending model intents become unconfirmed after cancellation, revocation,
deadline or terminal delivery; recovery refuses to repeat them. Validated prior
model responses can be reused only by exact request hash. SIGKILL qualification
tests interrupt both completed checkpoints and unconfirmed publication.

The migration also preserves ordinary Timeline editing after a pooled connection's
transaction-local agent settings reset to empty strings. An explicit database
control-flow branch avoids UUID casts in that case. Active agent effects retain
all membership, source, generation, lease and deadline fences; absent owner or
generation settings cannot satisfy them. A forced-generic-plan regression covers
both ordinary connection reuse and rejected agent writes.

Render orchestration uses the existing authenticated API and a stable idempotency
receipt under source/membership/lease fencing. An unconfirmed render can only be
reconciled to its exact existing job and Timeline; absence is an explicit stop, not
a repeated submission. The actual render worker persists an append-only FFprobe
receipt bound to job, input, Timeline, artifact and render version. The new
authenticated `/projects/:id/exports/:jobId/validation` endpoint returns it only for
a completed accessible job. Evaluating verifies duration, frames, dimensions,
codecs and frame rate before completion. Cancellation cleans up the bound render,
including admission whose acknowledgement was not saved: cleanup matches only the
exact durable receipt, actor, project and render job type, without resubmitting.
Every second the agent worker also looks for cancelled and failed runs whose render
has not ended, because the worker of such a run may be lost, and cancels them through the
same port. A worker without a planner does that too. No render can be admitted for an ended run.
This cleanup has a loop of its own, so the publisher, which settles expired runs and publishes
waiting ones, never waits for it. A cancellation that fails does not hold up the ones behind it, and
its turn comes again until the render has ended.

### QA88 repair: render cleanup authority and linearization

Heartbeat loss or a local non-completed result does not authorize cancellation.
The loop first reads durable terminal state and its cancellation generation:
an owning generation may clean up its Failed run; explicit user cancellation
advances the holder's generation once and authorizes cleanup of that Cancelled
run. Active, completed and superseded generations do not acquire this authority.
This lookup and cleanup share the existing five-second cleanup budget.

The internal render cancellation port requires that generation. It independently
matches the exact run/project, original actor's render idempotency receipt, job
type/subject and persisted attachment (if already acknowledged), and requires Failed/Cancelled state at the same generation.
The read of that committed state is the authorization. It stays true during the side
effect and after it, because a terminal run is never claimed, moved or given a render
again, so no run or job row is locked while the port waits for Redis. Already terminal jobs are
no-ops.

One attempt has three seconds, from the wait for a connection to the end. It is one transaction on
one connection:

- A transaction-level PostgreSQL advisory lock on the run lets one worker at a time ask for the
  cancellation, and the others skip it. A skip, a refusal and an error are rolled back before the port
  returns, so the lock is free then.
- PostgreSQL has a `statement_timeout` and a shorter `lock_timeout` for each statement, also for the
  `COMMIT`. Both are set again from the time that is left, less 250 ms for the rollback, and stay below
  the query timeout of the client. So PostgreSQL ends a statement that waits for a row before the
  attempt ends, and does not finish it later. Without enough time the statement is not sent.
- The cancel flag in Redis comes first, and the ledger after it. If Redis fails or does not answer in
  time, nothing is written. If the ledger fails, the flag stays, and the next pass checks the run again
  and repeats both. The port locks the row of the job only after the flag, and reads its state again
  then, so a render that has ended meanwhile keeps its result.
- If PostgreSQL does not confirm the end of the transaction in time, the connection is closed once and
  not used again. Only the outcome of a `COMMIT` that was already sent is unknown then, and the next
  pass reads it from the ledger.

The message of the cancelled job is removed from the queue after the commit. If that fails, the attempt
counts as failed, but the job stays cancelled and a worker drops the message.

The agent worker has a Redis client of its own for renders. A command of it fails when Redis has not
answered after one second. That is separate from the three seconds above, and it is no limit for a
publication: the first one waits until BullMQ is connected. The run does not wait for it, and offers its
render again.

A missing acknowledgement can only reconcile to the exact existing durable receipt; missing
intent/association never permits enumeration, resubmission or unrelated cleanup.
No public API/event schema or migration is changed by this repair.

The real-PG lifecycle test holds A beyond its lease, observes B generation+1 on
the same render, and asserts A is fenced without calling cleanup. The Linux media
proof additionally SIGSTOPs A for over five seconds outside all DB transactions,
starts B on the same single queued render, resumes A and checks no cancel flag.
It repeats twice and requires B to complete exactly two effects, valid FFprobe
output and a matching downloadable export. Separate user-cancel and held-cancellation
tests retain K07 behavior and unrelated-render isolation, and check that a terminal run
is refused to a claim, without a wait, while its cancellation is held. These are Coding
Agent regressions, not Re-QA.

### QA88 repair: canonical IP admission

Trusted address lists, literal endpoints and every resolved DNS address use the
same canonicalizer. It canonicalizes IPv6 and unwraps IPv4-mapped addresses before
subnet checks, denying IPv4 `169.254.0.0/16` and IPv6 `fe80::/10`; zone identifiers
are unsupported. Canonical approved addresses are pinned for dispatch and hashed
in the transport profile. Origin restrictions, TLS hostname checks, offline
loopback admission, budgets, retry limits and deadline behavior are unchanged.
The shared host/image conformance suite covers upper-case/expanded/mapped forms,
subnet boundaries, literal and DNS paths, and approved loopback/non-link-local
controls. No live provider qualification or production enablement is implied.

An approved entry can also be a subnet that the owner of the endpoint publishes, such as
`160.79.104.0/23`. The widest are /16 for IPv4 and /32 for IPv6. Every address of the DNS answer has
to be approved, and the link-local rule above still comes first.

The separate `qualification-entry.js` is invoked explicitly in an isolated test
container with `NODE_ENV=test`, `EDITAGENT_RUNTIME=development` and
`EDITAGENT_REPLAY_QUALIFICATION=isolated-v1`. It accepts bounded ephemeral stdin,
not API planning input or a production enablement flag. Production `index.js` and
its Docker CMD never select it. The 120-second
AgentRun deadline of the model and tool phase, the 600-second ASR deadline and the CI budgets
remain unchanged. The render wait has its own [budget](#render-budget).

The existing worker configuration boundary reads those flags once and creates an
in-process replay permit. Core services and worker ports receive that permit;
they never read environment variables. Default API/production repositories have
no permit and refuse controlled activation. A serialized copy cannot grant
authority. The architecture rule and its allowlist remain unchanged.

### The configured planner

Code: `packages/agent-core/src/planner.ts` and `planner-key.ts`. The settings are read by
`packages/shared/src/config.ts`; the [release guide](../release/README.md#turn-on-the-claude-planner)
lists them and says how to turn the planner on and off. The API and the agent worker both refuse to
start when the provider is named without the render catalog hash or with any other invalid value. Where
the key is, only the worker reads and checks.

- **Provider.** `anthropic` only, with a model from a closed list. The list has one entry,
  `claude-sonnet-5-5`. Another model needs a reviewed price, request shape and size in
  `planner.ts`, so it is a code change and not a setting. The endpoint is the constant
  `https://api.anthropic.com/v1`, and DNS answers outside the
  [addresses that Anthropic publishes](https://platform.claude.com/docs/en/api/ip-addresses) are refused.
- **Permit.** The settings give a second kind of in-process permit. It names the hash of one provider
  profile: model, price, sizes and evidence. A run is bound to that hash when it is admitted. The
  worker drives it only with the same profile. After a change of model or price an open run stops with
  `INTERNAL` before any further call. The permit cannot enable a replay, and the replay permit
  cannot drive the profile of the provider.
- **Runs.** With a planner, a run with a [target](#the-required-target) is opened as a short-form run
  (`1.3.0`), and a revision as `1.4.0`. A run with neither ends with `PLANNER_NOT_CONFIGURED`, because
  it asks for nothing that a planner could do. The prompts, their versions and the frozen context are
  those of the qualification. An admission has no field for instructions, so the request text of a
  targeted run is a fixed sentence of the server, with the level `balanced`. Such a run
  records no remembered style. With `targetMusicMood` it gets the capability `music` and the
  [music stage](#music) like any other short-form run, and without it neither. `targetBroll` does the same
  for `broll` and the [B-roll stage](#b-roll). No call to the model has either field or can ask for music
  or B-roll. The configuration has `"planner": "configured"`, and the run view says
  the same in `runtime.planner`.
- **Limits.** The operator sets the most that one run may reserve in tokens and in micro-dollars. They
  replace the sums of the configuration, and everything else about
  [reservation and budget stops](#implemented-contracts-and-execution) is unchanged. A call reserves its
  request bytes as tokens and its whole output limit, three times, so a run costs much less than it
  reserves. The defaults, 400,000 tokens and 0.75 USD, admit a short-form run over roughly 45 KB of
  transcript text, or 30 KB when a call has to be repaired. A longer one stops with `COST_BUDGET`
  before the call that would not fit. An idempotency key stands for the request of the creator, not for
  the planner or its limits, so a repeated request finds its run after the operator changed them.
- **Price.** `plannerPricing` holds input, output, cache-read and cache-write rates with a version, the
  source and the date. Receipts keep cache tokens in fields of their own when the provider reports
  them. No request asks for a cache. A cost is always the reported usage at the recorded price, and
  never a billed amount.
- **Request shape.** Current Claude models refuse a forced tool, sampling parameters and
  `thinking: disabled`. The adapter therefore uses `output_config.format` for structured replies and
  `tool_choice: auto` with one call for tools, and the planner sends `thinking: between_tools` with
  effort `medium`, so no output token goes to reasoning before a structured reply. The API enforces
  only a subset of JSON Schema: limits move into descriptions there, and every reply is still checked with the full
  schema. A thinking block in a reply is neither read nor stored.
- **Render.** A run outlives the session of its creator, so the worker does not call the API for the
  render. It writes the same job as the API does (`timelineRenderJob`) in the admission transaction,
  which holds the run, the membership and the state of the timeline and binds the job to the run. The
  job exists if and only if that transaction commits, and an aborted admission can write nothing later.
  The job goes on the queue after the commit. The run offers it again every five seconds while it
  waits, and a restarted worker does the same for a job that a lost one had stored.
- **Key.** Only the agent worker reads it, once, from a file. The file must be regular, at most 1 KiB,
  closed to other users, and hold one line. The key is in one closure and in the header of a request.
  It is in no setting, log, span, metric, receipt, table or queue. An error says what is wrong with
  the file, without its path.

#### Data sent to Anthropic

Each request has the model id, the output limit, the prompt of the repository, the JSON Schema of the
reply and one message. The message has only the following.

| Run        | Call                | Content                                                                                                                                                                                                                                                        |
| ---------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Short-form | Reading             | The fixed request sentence, the platform and length that the creator chose, the list of platforms and their names. After an unusable reply: safe validation codes. When the plan leaves the remembered style: the field, its remembered and its proposed value |
| Short-form | Scoring, up to four | The fixed request sentence, the target length, and **the text of every transcript unit of the clip** with its number and length in milliseconds                                                                                                                |
| Revision   | Reading             | **The text that the creator wrote**, and after an unusable reply safe validation codes                                                                                                                                                                         |

No request has video, audio, images, file names, storage keys, the project name, account data, the mood
of the music, the wish for B-roll, ids of users, projects or runs, or the key in its body. The transcript is what people said in the video, so it can hold
personal data. Anthropic also sees the network address of the server. What Anthropic keeps, and for how long, follows from the agreement of
the Owner with Anthropic, not from this repository.

Known limits: a live reply is not part of any test here. `tools/agent/claude-smoke.mjs` makes exactly
one real request when a person runs it, without a retry. The quality of a plan by a live model is not measured, and the red-team with
real models (US-602) has not been done.

## Highlight runs (US-307)

A run whose stored configuration is `LoopConfiguration@1.1.0` turns one video clip into
a shorter cut. It uses the same queue, leases, ledgers, tool executor, render step and
replay-only gate as a trim or split run, and it needs no migration. It is granted only
`editing.select-highlights@1.0.0`, with the permissions that trim and split already use.

1. The configuration states the target duration (3 to 600 seconds), the audience and the
   capabilities `highlights` and `render`. A transcript is required.
2. The loop reads the persisted word timings of the clip's source and divides them into
   numbered sentence units. An impossible request stops with `CAPABILITY_UNAVAILABLE`
   before any model call. The reason code goes to the worker log. A completed analysis
   without a recognized word is refused as `no_transcript`.
3. `EditPlan@1.1.0` has exactly one step. It names the clip, the stored duration and the
   tool, and it has no time field. The plan request holds the run context, which includes
   word timings.
4. The model scores the units in batches: relevance, clarity and hook from 0 to 100, with
   a short rationale. A scoring request holds unit numbers, text and lengths, and no
   timestamps. A reply that does not cover exactly the requested units is refused whole.
   A batch is limited by the reply size and by the provider's context window, with the same
   byte estimate that the provider port checks. When the calls left after one plan and one
   repair cannot cover every batch, the run is refused as `source_too_long` in step 2.
5. Deterministic code selects the units. The result is within 10% of the target, opens
   with one of the five strongest hooks, keeps the other units in source order and cuts
   only between words. Each piece begins on a composition frame, so the renderer trims
   nothing from its first word, and it grows into the silence beside it to last a whole
   number of frames. Without that room the timeline has a gap of less than one frame
   before the next piece. The renderer shows no blank frame there, but a render through
   Remotion can play that part of a frame past the cut. A unit is shortened at a word
   boundary only when no set of whole units fits. When no result meets these rules, the run stops with the same code as in
   step 2.
6. The tool repeats that selection from the scores. It proposes one or more `InsertClip`
   commands followed by one `DeleteRange` from zero. `finishStep` accepts no other shape
   from this tool and commits all commands, the receipt and the checkpoint in one
   transaction.

The commands are in `agent_steps.commands` and in the AgentExport 1.1 receipt. Applying
them to the original snapshot gives the published timeline, and each one has a domain
inverse. The agent-run API has no undo operation.

Scores and rationales are stored in `agent_model_calls.validated_result`. The last scoring
reply also holds the decision: the pieces, their units and roles, or the refusal. Audit
pages and exports do not return them. Treat a rationale as untrusted model text.

Selection runs without yielding, so its cost is bounded for the largest accepted input:
240 units, 99 pieces and 54,000 words. The last word of a shortened unit and the split
of a long sentence are found without scanning every word, and a unit test keeps the worst
known cases below 2 seconds. That is under the 5-second lease and the 10-second tool
timeout.

## Short-form runs (US-308)

A run whose stored configuration is `LoopConfiguration@1.3.0` turns one request, for a platform and a
length that the creator set, into one plan. It uses the same queue, leases, ledgers, executor, render
step and replay-only gate as the other runs. `EditPlan@1.2.0` belongs to range removal
(US-309), and no configuration has version 1.2.0. Migration
`0030_agent_short_form_outcomes.sql` adds the render deadline, the stages that were left out
and the refusal to the private session record.

### Platform presets

`packages/schemas/src/platform-presets.json` holds the presets: frame size, aspect ratio,
longest duration, safe zone and loudness target. The values for TikTok, Reels and Shorts and the
loudness target come from SRS section 9. The whole `square` and `landscape` presets apart from their
loudness target are choices of this repository. No preset has a default duration: the length comes
from [the target](#the-required-target) of the run.

A new platform is one more entry in that file. The loop, the model's reply format and the
checks read it from there. The frame must be one that the reframe tool can make, so a new
aspect ratio is a code change. The web app takes the platform list of the new-project wizard
and the safe-zone guides of the editor from the same file.

### Steps

1. The configuration states the audience and the capabilities. The run needs
   `highlights`, `reframe` and `render`. `remove_ranges`, `timed_captions` and `creative_memory`
   are optional. The last one lets the run [record its style](creative-memory.md#short-form-runs).
   `music` comes only from the [target](#the-required-target): a configuration that states it without a
   mood is refused. The same holds for `broll` and its field.
   The timeline has to hold one plain video clip without captions, a crop path or a zoom.
   A run without [its target](#the-required-target), or with a length above the cap of its platform, is
   refused before the next step.
2. The model reads the request and returns whether captions are wanted, and `fill` or `fit`. It repeats
   the platform and the seconds of the target, and the reply format has room for no others. The
   message holds the target, the request, the preferences and the preset names. It does not hold the
   transcript. A reply outside the closed schema is refused whole, and nothing is clamped.
   When the ratio of the platform is not the one that the project remembers, the model gets a
   [warning](creative-memory.md#deviations) and reads the request once more. An
   [invalid second reply](creative-memory.md#when-the-second-reading-gives-no-plan) leaves the first plan.
3. Trusted code builds `EditPlan@1.3.0`. It keeps the reading, a copy of the preset
   values, the steps, and every stage that was left out with its reason.
4. The highlight selection of US-307 runs with the planned duration. The cap of the preset
   narrows the 10% tolerance, so a 60-second TikTok is never longer than 60 seconds.
5. The other tool arguments come from the plan, the frozen context and, for cleanup, the
   pinned transcript. The model makes no tool call.
6. Before the render the loop checks the frame, the duration and the cap of the edited
   timeline. The render proof then binds the file to that timeline.

A resumed run builds the plan again from the stored reading. If a preset changed in the
meantime the plans differ, and the run stops with `PLAN_INVALID`. The optional `warning` of the plan
says which call gave the reading and why the other one was left out. It changes no step.

### Restart before the plan

A first reading and the reading after a warning can fail in the same way, but they mean different
things. Each call therefore stores its `purpose`, `reading` or `warning`, in the audit record that is
written together with the intent, in one transaction. The end of the call is written in one
transaction too: outcome, failure or receipt, budget stop, the checked reply and the events. A failed
`reading` that can be repaired has its `planning_feedback` event there, so it has exactly one whenever
the worker is lost. The purpose cannot change then.

Every kind of run first checks its recorded calls, before it uses a reply or repairs a failure. Each
call has to belong to this run: its place, its context, the profile with the prices, and the identity
in its receipt. A call that does not fit, or a valid one without a receipt, stops the run with
`PLAN_INVALID`. A stored `budgetStop` then stops the run again with the same reason. A call without
one is measured again against its own reservation, which covers calls from before that field. Nothing
takes a stop back or rewrites an old record. After that a recorded failure that allows no repair stops
the run again, before a stored reply is looked up.

A run that stopped before its plan was stored goes through its calls again, in their order:

- Each recorded call has to match the step by its place, its purpose and the hash of its request. A
  valid reply is used again, and a failed one counts as failed again. Nothing is asked or charged
  twice.
- Only a failed `reading` becomes `reading_validation_failed` in the next message. A failed `warning`
  has used the call for a repair and leaves the first plan. A failed score is no reading.
- A recorded stop, such as a refusal of the provider, stops the run again with the same reason.
- When a call does not match, the run stops with `PLAN_INVALID` and asks nothing. This includes a
  short-form run whose calls are from before `purpose`: nobody can tell what they were for, so
  nothing is guessed. Its audit stays readable.

### Stages

| Stage        | Tool                              | When it is left out                                                                                    |
| ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `highlights` | `editing.select-highlights@1.0.0` | Never                                                                                                  |
| `cleanup`    | `editing.remove-ranges@1.0.0`     | See "Cleanup" below                                                                                    |
| `reframe`    | `editing.reframe-video@1.0.0`     | Never                                                                                                  |
| `captions`   | `editing.add-caption@1.0.0`       | `not_requested`, `not_granted`, `no_safe_layout`, or `tool_rejected` when the tool refuses at run time |
| `broll`      | `editing.insert-broll@1.0.0`      | See "B-roll" below. A run that did not ask for it does not mention the stage                           |
| `music`      | `editing.select-music@1.0.0`      | See "Music" below. A run without a mood does not mention the stage                                     |
| `audio`      | None yet                          | Always, as `tool_unavailable`, until US-314 gives the timeline a loudness step                         |

A stage that is left out never passes in silence. The run view lists it in
`planning.skippedStages`, and the worker logs it as `agent.stage.skipped`. A reason that is
known before the first edit is also in the plan. `tool_rejected`, `nothing_to_remove`,
`length_limit` and `tool_limit` are known later, so they are in the view and the log only. A
run without its captions therefore still completes, and its view says so.

To connect a stage, add its step to `STAGES` in `packages/agent-core/src/short-form.ts`, its
arguments to `shortFormStepInput`, and the tool to the plan schema and the allow-lists.

### Cleanup

Cleanup cuts hesitation sounds out of the selected clips with the tool of US-309, its
permissions and its one `RemoveRanges` command per clip. The plan has one `cleanup` step
without a clip or a range, because the clips exist only after the selection. The loop works
out the ranges of one clip at a time and calls the tool until nothing is left to cut. Each
call is a tool attempt of its own, with its own receipt and undo.

- **What is cut.** Only sounds: `um`, `uh`, `uhm`, `erm`, `hmm`, and `ممم` with their longer
  spellings. Words that can carry meaning stay, such as "er", "like" and `يعني`. The words come
  from the pinned transcript, and the model has no part in the choice.
- **Silence is never cut.** CP2 is `NOT_MET`. No range is proposed for silence, and a cut that
  is mostly measured silence is dropped, by the same check that refuses it in a model's plan.
- **Length.** A cut stays out when the result would fall below 90% of the planned duration,
  when it would leave a piece shorter than one second, or when it would make the captions of
  a clip unreadable.

| Reason                 | Meaning                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------- |
| `not_granted`          | The configuration has no `remove_ranges` capability                                       |
| `evidence_unavailable` | The source has no measured silence, so nothing shows that a cut would not be silence      |
| `language_unsupported` | The transcript is not labelled English or Arabic. "um" is a word in other languages       |
| `nothing_to_remove`    | No hesitation can be cut                                                                  |
| `length_limit`         | At least one more cut would make the result too short. Earlier cuts can be there          |
| `tool_limit`           | The tool budget of the run is used up but for the later stages. Earlier cuts can be there |
| `tool_rejected`        | The tool refused a cut. The run goes on with the cuts that were made                      |

### B-roll

The stage exists only in a run whose creator set `targetBroll` (US-413). Other runs have the plan, the
context and the hashes that they had before. It makes one call after the captions, because it follows the
words of the finished cut. [B-roll](broll.md) describes the moments, the footage and the protected hook.

| Reason                 | Meaning                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evidence_unavailable` | The analysis has not looked for faces, so nobody knows which one would be covered                                                                                                                    |
| `tool_unavailable`     | The registry of the worker does not have the tool                                                                                                                                                    |
| `tool_rejected`        | No reviewed footage fits (`broll_no_match`), the search did not answer in time, the tool refused, or the footage was [taken down](asset-registry.md#credits-of-a-project-us-414) before it was saved |

### Music

The stage exists only in a run whose creator set `targetMusicMood` (US-414). Other runs have the plan,
the context and the hashes that they had before. It makes one call after the captions and the B-roll, because the bed
gets the length of the finished edit. [Audio mix](audio-mix.md#how-a-creator-gets-music) describes the
arguments and the choice of the track.

| Reason                 | Meaning                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `evidence_unavailable` | No speech was detected in the source, or nobody looked. Music could then cover words unnoticed                                                                                                   |
| `tool_unavailable`     | The registry of the worker does not have the tool                                                                                                                                                |
| `tool_rejected`        | No track of the library fits (`music_no_match`), the tool refused, or the track was [taken down](asset-registry.md#credits-of-a-project-us-414) before it was saved. The video has no music then |

### The required target

Every short-form run needs `targetPlatform` and `targetDurationUs`, which the creator sets in fields of
the [run request](agent-runs.md#admission-and-state) (Project Owner decision, 2026-12-30). They are the
only source of the platform and the length of the finished video. An optional `targetMusicMood` asks for
[music](#music), and `targetBroll` for [B-roll](#b-roll). Both are part of the same target. The text of the request and the
preferences are never parsed for any of them. The configuration has them as `shortForm.target`, and so has
the frozen context.

**Which runs are short-form.** A run is one when its stored configuration is `LoopConfiguration@1.3.0`.
General (1.0.0), highlight (1.1.0) and revision (1.4.0) runs are not, and nothing changes for them. An
admission body has no request text and no kind of run, so the API can see a short-form request only by its
target fields. One of them without the other is refused there. A body with neither is a valid general run,
and the loop refuses it when it is opened as a short-form run.

**Without the pair**, the run stops with [`target_required`](#refusals) as soon as the worker has it: before
the context, a reading, any model call, an edit, a render or a write to the creative memory. This also
holds for a run from before the pair was required, wherever it stopped: a stored reading or plan came
from the text, so it is not used. Its audit stays readable. Only a stop that its ledger holds already, such
as a spent budget, keeps its own reason.

**With the pair:**

- The preset of the platform is checked before the first reading. A length above its cap is refused with
  `duration_above_cap`, which has the requested length and the maximum. A platform that has no preset is
  refused with `platform_unsupported`. No model call is paid for in either case.
- The message to the model has the two values apart from the text of the creator, and the reply format
  has room for no others. A reply that leaves them is an invalid reply, like one with a wrong shape, and
  gets the same one repair. Nothing is replaced or clamped.
- Every plan is compared with the target before it is accepted: the only one, the one after a warning,
  the first one that stays after an invalid second reply, and a stored plan of a resumed run. A stored
  reading or plan that differs was changed, so the run stops with `PLAN_INVALID`.
- A text that states another length changes nothing and is no reason for a refusal. "Make a 61-second
  TikTok" with 45 seconds in the fields gives a video of 45 seconds. The text is stored, hashed and
  sent as it was written. That the fields set the video can be seen in the run: `target_platform` and
  `target_duration_us` of `agent_runs`, `shortForm.target` of the configuration, `target` of the frozen
  context, and the constraints and `targetDurationUs` of the plan.

### Refusals

A missing target, an unsupported platform or a duration above the cap stops the run with
`CAPABILITY_UNAVAILABLE` before the first model call. The duration is never shortened. The run keeps the
reason, and `GET .../agent-runs/{runId}` returns it in `planning.refusal` as an RFC 9457
problem that states the cap:

```json
{
  "type": "urn:editagent:problem:duration-above-cap",
  "title": "Duration above the platform limit",
  "status": 422,
  "detail": "The requested 90 seconds is above the TikTok limit of 60 seconds.",
  "code": "duration_above_cap",
  "platform": "tiktok",
  "requestedDurationUs": "90000000",
  "maximumDurationUs": "60000000"
}
```

An unsupported platform has the type `urn:editagent:problem:platform-unsupported` and no
cap.

`target_required`, with the type `urn:editagent:problem:target-required`, says that the run does not have
both `targetPlatform` and `targetDurationUs`. Its `platform`, `requestedDurationUs` and
`maximumDurationUs` are null, also when the text names a platform or a length: nothing was read out of
the text. A client that checks `code` against a closed list has to know this value before a worker that
writes it is deployed. The [admission](agent-runs.md#admission-and-state) answers one field without the
other with 400 and the same code.

The response itself is 200: it is the state of a run that was admitted, and the worker refused it. The web app shows its own English or Arabic text from the
fields, not `detail`. The worker logs the same facts as `agent.short_form.refused`.

### Captions

- **Long sources.** The caption command holds at most 65,536 characters, which is about five
  minutes of speech. The tool captions the whole source when that fits, so a later edit can
  bring back any part of it. Otherwise it captions the words that the clips keep. A clip that
  is made longer afterwards then has no captions in the new part.
- **Long words.** A word wider than a caption line is split into parts of about the same
  length that never break a letter from its marks. The parts share the time of the word.
- **What still fails.** Captions are left out as `tool_rejected` when the kept speech alone does
  not fit one command, or when words are spoken too fast to read at 24 characters per second.

### Render budget

Admission, model calls and tools share the 120 seconds of `AGENT_DEADLINE_MS`. The render
wait does not count against them. A 45-second captioned 1080x1920 final render took 326.7
seconds ([measurement](rendering-validation.md#us-315-preview-and-final-profiles)), so no
such run could finish inside 120 seconds.

- The budget starts when the run asks for its render, and it covers the check of the output.
  It is stored with the request, so a restarted worker does not start it again.
- The default is 15 minutes, a little under three times the measured render.
  `EDITAGENT_AGENT_RENDER_BUDGET_MS` sets it for the controlled worker, from 1,000 to
  3,600,000. The render worker's own job limit still applies.
- Cancellation ends the wait at the next heartbeat and cancels the render job.
- A render over the budget fails the run with `DEADLINE_EXCEEDED` and the planning stop
  reason `RENDER_BUDGET`, and its job is cancelled.
- The `render_result` audit event has the time that the run waited in `renderWaitMs`.
- A worker handles four runs at the same time (`AGENT_RUN_CONCURRENCY`), so a run that waits
  for its render does not hold back a queued run. While four runs are at work, a fifth one can
  still pass its own 120-second deadline and fail. More `agent-worker` processes add places.
  See [Delivery and concurrency](agent-runs.md#delivery-and-concurrency).
- The budget also covers the time that the render job is queued. One render worker renders one
  job at a time, so several long renders in a row can use up the budget of the last run.

### Limits

- **Loudness is not enforced.** The target is in the preset and the plan. No timeline tool
  sets it, and `render-job/1` has no field for it. The render rejects only a broken mix or a
  silent output; see [rendering](rendering.md).
- There is no subject track yet (US-207 only finds the faces), so `fill` crops the center and `fit` shows the
  whole picture on a blurred background.
- The configuration allows at most eight tool calls in one short-form run. Cleanup leaves
  room for the later stages and can therefore stop early.

## Revisions (US-415)

A revision makes one small change to an existing edit, such as "make the captions larger" or
"remove the part where I talk about pricing". It never builds the edit again. The configuration is
`LoopConfiguration@1.4.0`, the plan is `EditPlan@1.4.0`, and `packages/agent-core/src/revision.ts`
has the rules. A run starts with `revision` in the
[admission body](agent-runs.md#admission-and-state).

1. The model gets the request text and nothing else. It answers with a `RevisionReading`, a closed
   value that repeats what was asked. It is a structured reply through the provider port, so any
   configured provider can give it.
2. Trusted code finds what the reading refers to in the frozen timeline and the pinned analysis.
   A reference without exactly one meaning is refused with a reason. Nothing is guessed.
3. The plan has exactly one step with one command. So a revision is one version and one undo
   ([timeline versions](timeline-versions.md)).

| Request                       | Resolved to                                                                                                                                                      | Tool                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Remove a topic                | The sentences that say the words. Neighboring ones are one place. Two places need "first", "last" or "every" in the request.                                     | `editing.remove-ranges@1.0.0`        |
| Remove a time or a length     | A range of the video as it plays now, in whole microseconds. The tool moves its ends to the nearest word edge and frame. "First" and "last" count from the ends. | `editing.remove-ranges@1.0.0`        |
| Split at a time               | The one clip that plays then.                                                                                                                                    | `editing.split-video@1.0.0`          |
| Captions larger or smaller    | A quarter larger or a fifth smaller, or the nearest size that stays readable. The words can [wrap differently](timed-captions.md#readability-and-safe-zones).    | `editing.update-caption-style@1.0.0` |
| Caption color                 | One of nine named colors. The highlight takes the old color if the two would be equal.                                                                           | `editing.update-caption-style@1.0.0` |
| Music or voice louder/quieter | 6 dB, up to the limits of the [mix](audio-mix.md). Fades, ducking and the other level stay.                                                                      | `editing.mix-audio@2.0.0`            |

**Topic search** compares whole words and not meaning. Both sides lose case, Latin accents,
Arabic vowel marks and tatweel. Forms of alef, ya and ta marbuta count as one letter, and Arabic
digits equal Latin ones. A contraction such as "don't", a possessive such as "Sara's" and a number
such as "2,500", "3.5", "5:30" or "5-10" are one word each, and no part of them is found. This also
holds when speech recognition divides one into several transcript records, such as "$2" and ",500".
The [run contract](agent-runs.md) has the exact rule. A sentence without a clear end within 15
seconds is refused as `passage_unclear`.

The exact words come first. Only when no sentence has them, a phrase word also finds the spoken
word of a permitted pair:

| Word of the phrase | Spoken word | Needed for                                   |
| ------------------ | ----------- | -------------------------------------------- |
| pricing            | prices      | "Remove the part where I talk about pricing" |
| أسعار              | الأسعار     | The same request in Arabic                   |

- A pair counts for whole words and in this direction only. Nothing is derived from it: "prices"
  does not find "pricing", "pricing" does not find "price", and no other word in "-ing" or with
  the article ال is accepted.
- Every other likeness is refused as `topic_not_found`, whichever part was asked for, even when
  it is in one place only. No spelling rule can tell "orders" from "in order to", or حمد from
  الحمد. So plurals, other verb forms, the article ال, prefixes, pronoun endings, broken plurals
  and synonyms need a second request with the spoken word, or with times.
- Every word of the phrase needs its own match. One unsupported word refuses the phrase.
- A likeness still counts as a possible second place. "The part about the orders" is
  `topic_ambiguous` when "order" is said in another place, before or after, although the exact
  word is said once. Plurals, "-ing" in place of a silent "e", "'s", "'ll" and the like, ال with
  its prefixes, the endings نا, ها, هم and كم, and the numbers of a range count for this. Two places
  with the exact word are always ambiguous, also when a likeness stands between them.
- "First", "last" and "every" choose among the places that answer the phrase. When the exact word
  is said anywhere, those are its places only. A place with a likeness stays in the video, and the
  summary names the words that were found.
- A sentence that an earlier split or cut divides between two clips is refused as `several_clips`,
  so no half of it is left.
- The comparison is by spelling. Two words that differ only in a hamza, a ta marbuta or a final ya
  count as one, for example منى (a name) and مني ("from me"). The name علي and the word على ("on")
  are the exception. Alone, after a prefix and in a phrase, they never find each other.
- Two words with the same spelling and different meanings are one word.

**Refusals.** The run ends with `CAPABILITY_UNAVAILABLE` before a tool call, and
`planning.refusal` has the reason and a sentence in English and Arabic
(`packages/schemas/src/revision.ts`). These requests are always refused, because the timeline has
nothing that they could change:

- B-roll ("replace the B-roll at second 21"). A new short-form run can add it (US-413), and changing one
  clip arrives with US-527.
- Pace ("make it faster after the hook"). No run is granted `change-speed`.
- Parts such as the hook ("a shorter hook"). The timeline does not mark them.
- The words of captions, and two changes in one request.

**Safety.** The [silence gate](#range-removal-us-309) of every range removal applies: a source without measured
sound, or a range that is mostly silent, is refused. The security model describes
[what a hijacked reading can do](../security/agent-security-model.md). A tool failure ends the run,
because a revision has one tool attempt.

**Limits**

- One revision cuts one clip. A range over several clips is refused.
- A time that the model reads is not compared with the digits in the request. It is checked
  against the length of the video only. The summary states the times that were cut.
- Only the person who made the captions can change their style, as in the editor.
- The tests use constructed readings. They show what a reading does, not that a model reads well.
- Every revision ends in a render, like the other run kinds.

## Reproducible self-tests and evidence boundaries

- Build: `pnpm --filter @editagent/api... build`,
  `pnpm --filter @editagent/agent-worker build`,
  `pnpm --filter @editagent/render-worker build`.
- Unit conformance: `pnpm --filter @editagent/agent-core test`. Both HTTP adapters
  communicate with local fake servers; all four modes also use replay. These tests
  cover retry, cancellation, malformed/oversized/truncated/refused responses,
  concurrent admission, native cache accounting, SSRF denial and unknown outcomes.
- Real lifecycle: the four `agent-*.integration.test.js` files of the API use PostgreSQL,
  Redis/BullMQ and ToolExecutor. Their render boundary is explicitly stubbed; those
  tests establish no actual-media validity. Two highlight runs and two short-form runs go
  through the composition that agent-worker ships (`consumeControlledWorker`): one of each
  completes and one is refused. A third short-form run covers cleanup. Linux CI additionally retains all
  historical AgentRun/context authorization and recovery regressions.
- Packaged conformance: `sh infra/scripts/verify-agent-provider.sh IMAGE` runs the
  same committed cases (only import locations change) against actual deployed
  modules, offline/read-only/non-root. No hosted request or secret is mounted.
- Actual media: `pnpm render:test --graduation-demo` preserves the existing manual
  browser journey and then runs the packaged controlled worker against real
  PostgreSQL, Redis, S3, API, SDK and FFmpeg. It reloads the edited Timeline in the
  existing browser editor, plays/downloads the output, and independently checks
  H.264/AAC, 320x180, 25fps, 200 frames and eight seconds with FFprobe. The proposed
  plan is a declared replay fixture, not natural-language understanding.
- Short-form cut from actual media: the same command then runs the
  [prompt-to-reel journey](../testing/README.md#prompt-to-reel-journey). The packaged worker
  turns one minute of speech into a captioned 45-second Reel with replies from a cassette.
- Public CI evidence is allowlisted to the sanitized report, two screenshots and
  licensed sample MP4 under `.local/agent-loop-public/`. Private sessions, contexts,
  prompts, DB contents and raw provider data are never uploaded. A report's code
  identity distinguishes the PR head from the GitHub synthetic merge commit.

Recorded test results and exact-head workflow URLs belong in the frozen handoff.
The presence of a test or this contract is not evidence it passed. Full autonomous
editor acceptance, live model quality, CP1, caption/silence tooling and the decision to turn
the planner on in production remain separate gates.
