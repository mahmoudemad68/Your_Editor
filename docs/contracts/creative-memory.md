# Project creative memory

US-409. A project remembers its style decisions, so that a later section or a later agent run repeats them. Each decision is stored with the state of the timeline that it was made for.

No planner is configured in production, so no production agent run reads or writes the memory yet. The controlled loop does, and it runs only in isolated qualification. The settings route works today, without a screen.

## What is remembered

Code: `packages/domain/src/creative-memory.ts`. Every field is optional. An unknown field is refused.

| Field             | Values                                                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`   | `1.0.0`                                                                                                                                 |
| `editingStyle`    | `minimal`, `documentary`, `cinematic`, `energetic`                                                                                      |
| `pacing`          | `slow`, `medium`, `fast`                                                                                                                |
| `transitionStyle` | `cut`, `dissolve`                                                                                                                       |
| `aspectRatio`     | `9:16`, `1:1`, `16:9`                                                                                                                   |
| `fonts`           | A font ID for each [role](font-registry.md#font-roles-us-407)                                                                           |
| `captionStyle`    | The look of a [caption](timed-captions.md): four colors, outline, shadow, font and size. All eight together, without position or layout |
| `colors`          | `primary`, `accent` and `background` as `#rrggbb`                                                                                       |
| `zoomIntensity`   | 1.01 to 3, as in a [zoom](zoom.md)                                                                                                      |
| `musicGainDb`     | -60 to 12, as in the [audio mix](audio-mix.md)                                                                                          |
| `userPreferences` | One line of text, at most 500 characters, without control characters and [hidden characters](#hidden-characters)                        |

`editingStyle`, `pacing`, `transitionStyle` and `colors` are only advice for a planner: no tool takes them, so nothing compares a call with them.

### Hidden characters

Some characters show nothing to a reader, but a model reads them. A text could carry a whole instruction this way. `packages/domain/src/kernel/hidden-text.ts` defines them:

| Characters                                                                                                                          | Rule                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Tags (U+E0000 to U+E007F), direction overrides, embeddings and isolates, zero-width spaces, soft hyphens, fillers, annotation marks | Never allowed. The flags of England, Scotland and Wales are written with tags, so they are refused too |
| Variation selectors                                                                                                                 | U+FE0E and U+FE0F only, one directly after an emoji or in a keycap                                     |
| Zero-width joiner and non-joiner (U+200D, U+200C)                                                                                   | One directly after a letter that is not Latin, or a joiner between two emoji                           |
| Direction marks (U+200E, U+200F, U+061C)                                                                                            | One at a time                                                                                          |

The joiners stay allowed in Arabic script because correct spelling needs them: Persian and Urdu words take a non-joiner, as in "می‌روم", and the Arabic abbreviation "هـ‍" takes a joiner. No Latin word needs one. The marks stay because keyboards add them beside numbers in Arabic text, and they reorder no letters.

**What remains (Low, accepted).** Somebody could place single allowed characters in a visible text so that their positions have a meaning. This is a small channel that a reader does not see. It cannot spell text for a model, and closing it would break Persian, Urdu, Arabic and emoji.

The characters that stay are for use inside a text. Alone they are no content, so the same file has a second rule, `hasVisibleText`: a text says something when at least one character is left that is no space, control character, format character, combining mark or ignorable character. The rule looks at character classes. It cannot know what a font draws, so a visible class without ink, such as the empty braille pattern U+2800, passes.

| Text                                          | Without visible content                                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| New preferences                               | Refused. `null` forgets the preferences                                                            |
| The request of a new run                      | Refused with 400. A stored run from before this rule stops with `PLAN_INVALID` before a model call |
| Optional text for a model, older rows as well | [Left out](agent-context.md#sanitation-policy)                                                     |

The settings route refuses new preferences with a hidden character. A request is different: it is accepted when it has visible text, and the run keeps it exactly as it was written, as evidence. Only the model gets the cleaned text. A row of preferences from before this rule can still be read and repaired, and the context builder removes the characters before a model sees the text. It does the same with the request, the words of the transcript and every other untrusted text, and it does so before it looks for credentials.

## Storage

`project_creative_memory` (migration `0036`) gets one row for each change. The row with the highest `revision` is the current memory, and older rows stay. Each row holds the whole memory, its origin, the actor, and:

- `timeline_id` and `timeline_sha256`, the timeline and its state when the row was written. Both are empty for a settings change that names no timeline.
- `execution_id`, the audited tool execution. It is empty for a settings change.

A write locks the project, so two writers take turns. In the same transaction it checks that the actor is an Owner or Editor now, and that the timeline and every font belong to the project. A write that changes nothing adds no row.

**Named timeline versions (US-417, PR #208).** They are not on the base of this change, so the memory uses the state hash that a timeline already has. A version stores the same hash as `state_sha256`. It can therefore find its memory by `timeline_id` and hash, or get a column for the memory revision. Restoring a version does not restore the memory. Whether it should is a decision for that story.

## Who writes it

| Origin           | Writer                                                                     | Rule                                                                                              |
| ---------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `agent_decision` | The tool, for the agent's own choice                                       | Fills fields that are empty. A call that would replace a value is refused with `memory_conflict`. |
| `user_request`   | The tool, for what the user asked for in the chat. No caller uses it today | Replaces values                                                                                   |
| `user_settings`  | `PATCH /projects/{projectId}/creative-memory`                              | Replaces and forgets values. The only origin that can write `userPreferences`.                    |

### Tool

`memory.record-style@1.0.0` takes `basis` (`agent_decision` or `user_request`), a list of fonts by role, and any of the other fields except `userPreferences`. It runs on a timeline of the project and changes no timeline. Its permission is `memory.write`, which no other tool has. A run gets it only with the stored capability `creative_memory`. The [creativity level](../security/agent-security-model.md#creativity-level) limits which fields it may set.

`basis` is a claim of the caller. The [security model](../security/agent-security-model.md#project-memory) says what a false claim can do.

### Settings route

`GET /projects/{projectId}/creative-memory` returns the memory, its revision and its timeline hash to every member. Revision 0 means that nothing is remembered. `PATCH` is for an Owner or Editor. A field that is missing stays, `null` forgets it, and `fonts` and `colors` change one name at a time. `timelineId` is optional and ties the change to the current state of that timeline.

## Deviations

`ToolExecutor` compares a call with the memory after the call passed every other check. A deviation is a warning. The call runs unchanged, and nothing is repaired without being said.

| Tool                                                   | Compared field  | Tolerance |
| ------------------------------------------------------ | --------------- | --------- |
| `editing.add-caption`, `editing.update-caption-style`  | `captionStyle`  | None      |
| `editing.set-font-role`                                | `fonts`         | None      |
| `editing.reframe-video`                                | `aspectRatio`   | None      |
| `editing.add-zoom`                                     | `zoomIntensity` | 0.05      |
| `editing.add-music`, `editing.mix-audio` (music level) | `musicGainDb`   | 1 dB      |

The tolerances are a choice and were not measured with viewers. 0.05 is 5% of the frame size: 1.2 and 1.25 count as the same zoom, 1.2 and 1.3 do not. 1 dB is about the smallest change of level that most people notice. Colors, sizes, fonts and ratios are chosen from exact values, so any difference is one that somebody can see or that comes from another choice.

The warning has two readers:

- **The model, before the edit.** In a short-form run the only choice that can leave the memory is the platform, and with it the ratio. When the plan that follows from the first reading has another ratio than the remembered one, the model reads the request once more, and that message has `warnings`: the code, the field, the remembered and the proposed value, and the tolerance. All of them are closed values. The prompt says that a warning is no instruction and that the request comes before the memory. The second reading counts, whether it changed or not, and it may correct a wrong first one. The first plan stays only when the request itself shows that [the second reading alone is wrong](#when-the-second-reading-gives-no-plan).
- **The log, when the call runs.** The worker logs `agent.memory.deviation` with both values, which are closed style values. In a run whose model still decides after the call, the feedback of its next message has `memory_deviation:<field>`.

The second reading is a model call like any other: it counts against the calls, tokens and cost of the run. It takes the one call that a run keeps for a repair, so it is left out when an invalid reply has already used that call. Then only the log has the warning. The same goes for a value that a person saves while the run is working, because the warning compares with the frozen context.

#### When the second reading gives no plan

Two readings that differ show only that one of them is wrong. The run keeps its first plan when [what the request states](agent-planning.md#what-the-request-states) settles which one:

- The first reading keeps to every value that the request states.
- For the platform and the length, wherever the two readings differ, the request states the value, or for the length shows that it asks for none. An `unknown` value is no evidence. A [target](agent-runs.md) states both values.
- The first plan can be prepared from the same timeline, transcript and permissions.

An invalid reply is no second reading, and with a target every reading that leaves it is one. For `reply_invalid` the first plan only has to keep to the request and be possible.

| `warning.rejected`     | The second reading                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `reply_invalid`        | Is outside the closed schema or was cut off                                         |
| `platform_unsupported` | Names no platform of the presets                                                    |
| `duration_above_cap`   | Asks for more than the cap of its platform                                          |
| `invalid_target`       | Asks for a length that is no valid target of a selection                            |
| `source_too_long`      | Asks for a length for which the source has more speech than one selection can score |
| `source_too_short`     | Asks for a length that the source has too little speech for                         |
| `request_conflict`     | Could give a plan, but leaves a platform or a length that the request states        |

The plan stores this reason and which of the two calls it follows from. Without that evidence the failure of the second reading ends the run with its own reason and problem. For example, a request for a 61-second TikTok ends with `duration_above_cap` even when the first reading said 45 seconds. Every other failure ends the run as before: a refusal of the first reading, a provider that refuses or is not available, a lost permission or tool, a spent budget and any unexpected error. A failed call stays in the ledger and stays charged.

A run that stops before its plan is stored continues with the same calls. See [restart before the plan](agent-planning.md#restart-before-the-plan).

A [revision](agent-planning.md) gets no second reading. Its request is one explicit instruction for one change, and that comes before the memory. The log still has the deviation.

Only the agent composition gives the executor a memory to compare with. A person who edits by hand gets no warning.

If the memory cannot be read, a call that states a style stops with `execution_failed`. It does not run without the comparison.

## In the context

`untrustedData.creativeMemory` holds the revision, the timeline hash and every remembered field, or null. It is part of `inputSha256` and is never truncated. The context of a run is frozen, so a change during a run counts from the next run on.

## Short-form runs

A [short-form run](agent-planning.md#short-form-runs-us-308) uses the remembered caption look on the caption layout of the platform. With the optional capability `creative_memory` it also records two decisions after its edits and before the render: the aspect ratio and the caption look. Both are an `agent_decision`, so they fill empty fields and never replace a value. The ratio follows from the platform in the request, but a model read that platform, and a reading is no proof of what a person asked for. Each decision is a call of its own. When a write is refused, the worker logs it and the run continues.

The video still follows the request. Only the memory keeps the older value, until a person changes it in the settings.

The model reads the request without the memory, apart from the [warning](#deviations), and no run kind offers it the memory tool. Trusted code makes these two calls.

## Limits

- The reading of a short-form request has no field for a caption look, a zoom or a color. A sentence such as "use yellow captions" therefore changes the memory only through the settings route, or through a later planner that calls the tool with `user_request`.
- An edit in the timeline editor does not change the memory.
- Captions in a remembered large size can be too wide for a frame. The caption tool then refuses them, and a short-form run leaves them out and says so.
- A tool write is committed before the executor closes its audit record. If that last step fails, the memory has the row and the caller gets an error. A repeated call changes nothing.
- Old rows are never deleted.
- No run may use `editing.add-zoom` today. The tests show equal zooms with the real tool, executor and memory and a scripted sequence of calls, not with a planner.
