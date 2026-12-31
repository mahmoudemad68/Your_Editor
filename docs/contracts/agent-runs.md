# AgentRun and AgentStep v1.0.0

US-303 and US-306 implement durable execution infrastructure. The default production
driver is `infrastructure-v1`; it reaches Planning and fails with
`PLANNER_NOT_CONFIGURED`. It neither runs an LLM nor reports a successful AI edit.
When the operator has turned on [the configured planner](agent-planning.md#the-configured-planner),
a run with a target and a revision get the driver `controlled-loop-v1` with
`"planner": "configured"`. Every other run ends as before.
US-301/302/304/305 and CP1 remain separate dependencies. CP2 remains NOT_MET.

## Admission and state

`POST /projects/{projectId}/agent-runs` accepts only an `idempotencyKey` (16–96
ASCII letters, digits, hyphens or underscores) and optionally BOTH `timelineId`
and `stateSha256`. With both of them it also accepts either a `revision` or a target, described
below. No other prompts, and no tools, scripts or caller-selected executable paths are accepted. Owner/Editor can start/cancel; current project members can read.
Foreign and nonexistent resources produce the same 404. Cookie mutation requests
retain the existing CSRF guard. Authentication uses the existing session boundary:
an access token is refused once its session signs out.

Admission is unique by project, actor and hash of idempotency key. Reusing a key
with different source identity returns 409. At most eight nonterminal runs per
project are admitted under a project advisory lock. The original Timeline snapshot
and content hash are captured inside the admission transaction, never reconstructed
from a changed timeline. Snapshots remain private database data.

`revision` is `{ request, creativity }` (US-415): one change to the current video in 1 to 1,000
characters, and the [creativity level](../security/agent-security-model.md#creativity-level).
The server sets every other part of the configuration. A request without
[visible text](creative-memory.md#hidden-characters) is 400, and any other is stored as it was written.

- A server without a planner answers 503 with the code `PLANNER_NOT_CONFIGURED` and stores
  nothing. That is the default. Membership is checked first, so a person outside the project still
  gets 404.
- A `stateSha256` that is not the current state of the timeline is 409. A timeline that changes
  after admission ends the run with `STALE_SOURCE` or a failed step, and the change of the other
  person stays.
- An idempotency key stands for its request text and level too. The same key with another
  request is 409. A change of the planner or of its limits is no other request.

A target is `targetPlatform` and `targetDurationUs`: what the finished short-form video has to be. The
creator sets it in fields. Every short-form run needs both, and they alone set its platform and its
length: the text of the request is never read for either.

- One field without the other, or with null, is 400 with the code `target_required`, and nothing is
  stored. A pair without a timeline and a pair next to a `revision` are 400 too.
- A body without the pair is a valid request for a run that is not short-form. The body does not say what
  kind of run it is for, so the loop refuses a short-form run without the pair, with the same code and
  before any model call. See [the required target](agent-planning.md#the-required-target) for the rule.
- `targetPlatform` is the id of a [platform preset](agent-planning.md#platform-presets), and any other
  value is 400.
- `targetDurationUs` is a decimal string of integer microseconds (ADR-008) with whole seconds, from
  `1000000` to `3600000000`. The unit of a reading is a second, so a fraction is 400 and is never
  rounded.
- A length above the cap of the platform is admitted. The run refuses it before any edit, with
  `duration_above_cap` and both lengths, so there is one place that knows the cap.
- Whole sentences are selected and hesitations are cut out, so the finished video can be up to 10%
  shorter or longer than the target. It is never longer than the cap.
- `targetMusicMood` is optional and only valid next to the other two (US-414). It is one value of the
  closed list `MUSIC_MOODS`, and any other value is 400. It asks for a
  [track of the music library](audio-mix.md#how-a-creator-gets-music) with this mood. Without the field
  the video has no added music. Alone it is 400 with `target_required`.
- `targetBroll` is optional and only valid next to the first two (US-413). `true` asks for
  [B-roll](broll.md#how-a-creator-gets-b-roll). `false` is the same as no field, and any other value is 400. Alone, `true` is 400 with `target_required`.
- The target is stored with the run (migrations 0043, 0046 and 0047) and never changes. The key stands for it too: the
  same key with another platform, length, mood or wish for B-roll, or without them, is 409.
- When a controlled session is opened for the run, it gets the pair from the run. A session of
  another kind, or one that states another pair, is a conflict. See
  [the required target](agent-planning.md#the-required-target).

In the web app platform and length are required fields of one form (`target-fields.tsx`), with the limit of the
platform, in English and Arabic. The form says that the text of the request sets neither. No platform is
chosen in advance. "Background music" is optional and starts with "No music", and "Add B-roll" is an empty checkbox. A video that is not short-form is a choice of its own in the platform field, so nobody
sends a request without the two values by accident. A run that was refused for its target, or that left
stages out, was short-form, and its form does not have that choice. A failed or cancelled run of a timeline
shows the form beside "Run again", with the values that its refusal states. The composer of the demo
assistant has it too, and starts with the platform and the length that its sample instruction names. It has no field for music or B-roll, because it changes no real video.
The first run of a timeline starts in the live editor. The "AI assistant" tab has the same form, with music and
B-roll off, and binds the request to the timeline on screen and its current saved hash. The tab has no text
field, also when a planner is configured. It offers no run without a saved timeline, during a save, or while an
edit is not saved. The web server cannot know whether the API has a planner, so the tab says what happens
without one. "Start a run" on the Runs page still sends a key alone, and the page points to the editor.

A run that is not short-form has no target and is stored, hashed and answered as before. The run view does not repeat the
target, because its schema is closed and older clients would refuse a new field.

Oversized and unreadable bodies are refused before admission, as described in
[HTTP request bodies](http-request-bodies.md).

The normal graph is Pending → Observing → Planning → Executing → Rendering →
Evaluating → Completed. Executing may skip Rendering and enter Evaluating for a
command-only run. Any nonterminal state may become Failed or Cancelled. Terminal
states cannot be reopened. Retries resume a checkpoint; they do not rewind states.
There are at most 64 tool steps, 256 events, three broker attempts and a 120-second
deadline from admission to the end of the last model or tool step. This does not change
the separate 600,000 ms ASR deadline.

A controlled run that asks for a render waits for it on a budget of its own, 15 minutes by
default; see [Render budget](agent-planning.md#render-budget). `deadlineAtMs` stays the
120-second deadline, so a run in Rendering or Evaluating can be alive after it. A render over
its budget ends the run as `Failed` with `DEADLINE_EXCEEDED` and the planning stop reason
`RENDER_BUDGET`. States and transitions are the same as before.

Stop reasons are `PLANNER_NOT_CONFIGURED`, `CANCELLED`, `ACCESS_REVOKED`,
`DEADLINE_EXCEEDED`, `EXECUTION_UNCONFIRMED`, `TOOL_FAILED`, `STALE_SOURCE`,
`STEP_LIMIT` and `INTERNAL`. Public summaries are enum values, never exception text.
Runtime Zod schemas live in `packages/schemas/src/agent-run.ts`. MediaAnalysis and
JobEventV1 contracts are unchanged.

## Durable execution and effects

Migration 0022 adds run, immutable step identity and append-only event tables.
All checkpoints, event sequences and revisions advance in a single PG transaction.
The existing US-129 JobRepository and BullMQ adapter perform delivery, retry and
broker lease handling. Nonterminal PG rows form the durable admission outbox and
are rechecked by the worker after Redis outages. Readiness probes PG, Redis and the
AgentRun table; accepting TCP alone is insufficient.

### Delivery and concurrency

One worker process publishes the pending runs and handles up to four of them at the same time
(`AGENT_RUN_CONCURRENCY` in `packages/agent-core/src/contracts.ts`). A run keeps its place
until it ends, including the time that it waits for its render. The value is a constant, not
an environment setting. `checkedRunConcurrency` refuses to start a consumer whose PostgreSQL
pool is smaller than twice the concurrency plus two, because a run that asks for its render
can hold two connections. The cleanup of abandoned renders needs one more. The isolated
qualification runner handles one run at a time.

Runs of one timeline are handled one after the other, oldest first. A later one is published
only when every earlier one has ended, because its edit would make the earlier render fail
the check of its output. It takes no place in the worker meanwhile, but its 120-second
deadline still runs from admission. So a run that is admitted on a timeline during a long
render can fail with `DEADLINE_EXCEEDED`.

Agent leases last five seconds, with a 250 ms heartbeat during controlled tool
execution. Every write checks generation, owner, deadline, current membership and
project deletion. Durable cancellation increments generation and immediately makes
the run terminal. The database admission trigger orders stable ToolExecutor receipt
creation with cancellation/revocation. The guarded primitive admits only
`editing.trim-video@1.0.0`, `editing.split-video@1.0.0` and, in the controlled loop,
the tools that the [security model](../security/agent-security-model.md) lists by capability. Records of the `infrastructure-v1` driver stay at 1.0.0
and refuse range removal; 1.1.0 step, event and export records can name it.
Production does not select or execute any of them unless the operator turned a planner on.

A tool intent and stable execution identity are persisted before invocation. The
Tool SDK audit primary key admits that identity once; duplicate identity requests
do not reexecute. Successful proposals, canonical Timeline changes, causal receipts,
checkpoint and result event commit atomically. A deferred trigger rechecks deadline
and lease at commit, including lock waits. Completed checkpoints are resumed at the
next ordinal. A running intent after death has an unconfirmed outcome and fails
closed; no proposal or external effect is guessed or repeated. This is not a claim
of exactly-once arbitrary external side effects.

Scripted drivers exist only in `*.test.ts` fixtures and are removed from production
images. No request or environment configuration enables them in the production
composition root. SQL and Redis transport failures are not reported as successful
agent work. A completed Job means its infrastructure driver finished, not that its
AgentRun succeeded; consumers must read AgentRun state and stopReason.

## Project run history

`GET /projects/{projectId}/agent-runs` returns
`{ schemaVersion: "1.0.0", runs, hasMore }` (`AgentRunListV1Schema`): the project's
runs, newest first by server admission time, in the same view as `GET .../{runId}`.
`limit` defaults to 50, maximum 100. `hasMore` reports that older runs exist. To read them,
send the id of the last run as `before`; the page then starts at the next older run. A `before`
that is not a run of this project is 400, also when the run exists in another project. Any
current member can read the history. A foreign, deleted or unknown project produces the same 404. The page contains no events, prompts or snapshots, and no cost: model providers report no
billed cost, so there is no total to give.

The web app lists these runs in the Runs tab of a project (US-318). Each run links to its
recorded steps and, when it requested one, to its render. The duration is the time from
admission to the final state, `updatedAtMs - createdAtMs`. The tab says that prompts are not
shown and that the cost is not available.

## Audit, export and replay

`GET .../{runId}`, `POST .../{runId}/cancel`, `GET .../{runId}/audit`, and
`GET .../{runId}/export` authorize every request against current membership.
Audit/export pages default to 50, maximum 100. The first page captures an immutable
through-sequence. Cursors bind the run and both persisted event anchors; invalid,
cross-run, missing or forged anchors fail. They are navigation tokens, not access
grants. Sequence is authoritative; event UUID/time is not an ordering mechanism.

Each actual tool admission has a tool-intent event, allowlisted name/version, input
SHA-256 and stable receipt. Confirmed results record output hash, measured duration,
actual SDK cost, command receipt and checkpoint. Unconfirmed results explicitly
have unknown timing/output/cost. No LLM ran, so tokens are null with
`tokenMeasurement=not_applicable` and `decision=no_llm`, not fabricated zeros.
The model audit of a short-form reading also has `purpose`, which is `reading` or
[`warning`](agent-planning.md#restart-before-the-plan). It is missing on every other call and
on calls from before the field.
The internal correlation UUID is generated by the server. The request correlation
is represented only by its SHA-256, preventing arbitrary header text entering audit.
No raw tool input, complete transcript, prompt, storage key, media, stack or account data is
included. The export of a revision that removed a topic does hold a few spoken words: the ones
that the topic was found by, described below.
Trim, split, highlight and reframe command payloads contain IDs, coordinates and
closed settings only; a `RemoveRanges` payload also has the closed source label of each
requested range. An `AddTimedCaption` command is exported without its caption blocks, which
hold the spoken words and their times. `blocksSha256` stands in their place, next to the
hash of the analysis that the words came from.

The `render_result` event of a controlled run has `renderWaitMs`, the time from the render
request to its result.

A 1.1 view can hold two more facts about a short-form run in `planning`. `skippedStages`
lists each stage that the result went without, with its reason. `refusal` is an RFC 9457
problem with status 422 for a request that cannot be met, and it states the cap. Both are
described under [Short-form runs](agent-planning.md#short-form-runs-us-308). The request for
the run itself still answers 200, because the refusal is known only after admission.

A revision has `planning.revision` once its change is saved: the change in numbers and a summary
in English and Arabic. After the removal of a topic, both also name the words of the transcript
that the topic was found by: at most five, each at most 30 characters, and only letters, marks
and digits, with the signs inside a word or a number such as "don't" and "2,500". Every reader of
the run may read the transcript too, but an export with these words can be passed on. A revision that is not done has `planning.refusal` with the code
`revision_refused`, a `reason` and a `message` in both languages. A refusal repeats neither the
request nor the transcript. See [Revisions](agent-planning.md#revisions-us-415).

A topic is found by its exact words. Two inflections count as well, "pricing" for "prices" and
أسعار for الأسعار, and never the other way round. A word that only looks like the topic never leads
to a cut.

The request and the transcript are divided into words by the same rule:

- An apostrophe between two letters or digits is part of the word, straight or curly. "Don" does
  not find "don't", and "its" does not find "it's". Quotation marks around a word are not part of
  it. Beside an Arabic letter an apostrophe is always a quotation mark. A height such as 6'2" is one
  word, with straight, curly or prime marks: "2" does not find it. The mark for inches is ignored.
- A comma, point, colon or slash between two digits is part of the number, and so are the Arabic
  signs ٬ ٫ and ،. "500" does not find "2,500", "5" does not find "3.5", and "30" does not find
  "5:30". Arabic digits and signs equal the Latin ones, so "2,500" finds ٢٬٥٠٠. The number has to
  be written alike otherwise: "2500" does not find "2,500".
- A hyphen or an en dash between two digits makes a range or a date, which is one word too. "10"
  does not find "5-10". The summary has no hyphen, so it names the numbers "5" and "10".
- Currency and percent signs are ignored: "$500" finds "500 dollars" and also "500 people".
- Every other sign divides words. "House" finds "in-house", "five" finds "twenty-five", and "19"
  finds "COVID-19".
- A possessive is another word: "Sara" does not find "Sara's", because "here's" and "let's" are
  written the same way. "Sara’s" and "Sara's" are equal. In "the owners' shop" the word is "owners".

Speech recognition often divides such a word into several transcript records: " $2" and ",500", or
" 3", ".5" and "%". They are joined before the search, so the rule above holds for them, and the
summary names the whole number:

- A space between two records always divides them. The recognizer writes one before each new word.
- Without a space they are joined only where a sign of the rule stands between two digits, or an
  apostrophe between two letters that are not Arabic. The sign begins the next record or is a record
  of its own. After a sign at the end of a record a new word begins, as in "2." and "500".
- A pause of 0.7 seconds or more divides letters, but not a number: "$2", a pause and ",500" are
  still "2,500", however long the pause is. "500" does not find it, and a cut for "$2,500" includes
  the pause. In a transcript without any spaces this holds for a record that begins with a sign and
  a digit, or with a percent sign. A sign in a record of its own, such as the "," of "2", "," and
  "500", and the apostrophe of a height can be punctuation there, so such a pause divides them.
- The cut keeps the times of the transcript: the start of the first record and the end of the last
  one of the sentence. When an earlier split goes through the sentence, also between the records of
  one number, the request is refused as `several_clips`.
- In a transcript without any spaces, an opening quotation mark can look like an apostrophe. A
  quotation of several words is then not found, and the request is refused.

Two reasons ask for a more exact request:

- `topic_not_found`: no sentence has the words. A plural, a possessive, another ending or the
  article ال is another word. Send a new request with the word as it is spoken in the video, or
  with times.
- `topic_ambiguous`: the words, or words that look like them, are in several places. This also
  holds when a sentence with a similar word stands between two sentences with the exact one, and
  when "Sara's" is said in another place than "Sara", or "5-10 hours" in another place than "10
  hours". Send a new request for the first, the last or every place, or with times.

A refused run changes nothing and is not resumed. The new request needs a new idempotency key.

Exports include source project/timeline identity, original snapshot hash and
versioned commands with pre/post hashes and receipts, paginated with the same
through-sequence. Obtain the immutable original snapshot through an authorized
project-data channel; it is deliberately not dumped into the default export.
`replayAgentCommands(original, pages, transcripts)` validates the original hash, contiguous
full event sequence, receipts and every intermediate command hash. It applies domain
commands offline. A run with captions also needs `transcripts`, a lookup that returns the
words of the pinned analysis. The operator reads that analysis through the same authorized
channel as the snapshot. Replay builds the caption command again with the code of the tool,
and refuses it unless it equals the exported one, hash of the blocks included. Without the
analysis, for example after it was replaced, such a run cannot be replayed from its export. It never invokes tools, publishes changes or repeats effects.
All pages must be supplied, in order, from the first page through nextCursor=null.

## SSE reconnect and limits

`GET .../{runId}/events` uses PG-backed catch-up, distinct from live-only JobEventV1.
Each SSE id is `{sequence}.{eventUuid}`. Resume with `Last-Event-ID` or `after`;
conflicting headers/query cursors are rejected. The anchor must exist in this run.
PG fetches at most 32 events at once, always ordered. Duplicate delivery is handled
by sequence/event identity; clients must ignore already applied identities and
reject a conflicting event for an applied sequence. There is no claim of Redis
replay. API/worker restarts retain PG history.

The access token's signature and expiry, its session's sign-out state and project
membership are reverified while subscribed, including before every event write.
Once a sign-out has reported success, on any API instance, no event is written to a
stream of that session; [Sign-out and open streams](../architecture/data-model.md#sign-out-and-open-streams)
gives the mechanism and its limits. Membership and token expiry have no such order:
an event whose check has already passed can be written just after the change.
A signed-out, revoked or expired stream is reset at its next check. An idle stream
checks after each poll, about every 250 ms. A session check that takes longer than
2 seconds also resets the stream. A slow run lookup delays the reset, and nothing is
written meanwhile. Before the stream opens, a session that cannot be looked up is 503.
Refresh rotation does not end a stream. Reconnect performs fresh authentication. One write is in flight, with a
five-second completion deadline. Each stream ends after 120 seconds or 256 events;
clients reconnect from the last applied id. Limits are four streams per actor and
64 per API process. Shutdown closes tracked connections. Export/stream limits do
not grant access to private history. No browser security setting changes are needed.
