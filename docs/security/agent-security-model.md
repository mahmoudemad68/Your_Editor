# Agent security model

US-319. This page describes what an agent run may do, where that is enforced, and which tests prove it. Threat IDs are from the [threat model](threat-model.md).

The starting assumption is that prompt injection sometimes succeeds. A transcript, a filename, on-screen text or the creator's request can contain instructions, and a model may follow them. The model is therefore treated as an untrusted caller. No permission depends on what a prompt says, on what the model claims, or on a tool list staying hidden.

By default the production agent worker has no planner. It stops with `PLANNER_NOT_CONFIGURED` and executes no tool. The controls below apply to the controlled agent loop. It runs in isolated qualification, and in production only when the operator turned on [the configured planner](../contracts/agent-planning.md#the-configured-planner), with the same controls.

## Permission sets

A run holds a `RunToolGrant` (`packages/tool-sdk/src/run-permissions.ts`). It names one run, one caller, one project, one timeline, exact tool versions, the assets the run may reference, and one or more permission sets:

| Permission set  | Covers these manifest permissions             | Meaning                                                                                                                                       |
| --------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `media.read`    | `project.read`, `asset.read`, `analysis.read` | Refer to media and analysis of the run                                                                                                        |
| `project.write` | `project.read`, `timeline.propose`            | Propose commands for the run's timeline. The tool returns a proposal; the run commits it in a fenced transaction. Source media never changes. |
| `render`        | `project.read`, `asset.read`, `render.create` | Create new derived media or the final render                                                                                                  |
| `memory.write`  | `project.read`, `memory.write`                | Write the style memory of the project. No timeline or media changes.                                                                          |

There is no permission for a shell, a process, a host path, the network, deletion, or writing a source asset. A manifest that asks for one is rejected at registration.

`runToolGrant` (`packages/agent-core/src/run-grant.ts`) derives the grant from the durable run: the capabilities stored at admission, the run's actor, and the frozen source timeline. A resumed run gets the same grant. Model output is not an input.

| Stored capability             | Permission sets                                        | Tool                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trim`                        | `media.read`, `project.write`                          | `editing.trim-video@1.0.0`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `split`                       | `media.read`, `project.write`                          | `editing.split-video@1.0.0`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `remove_ranges`               | `media.read`, `project.write`                          | `editing.remove-ranges@1.0.0`. See below.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `highlights`                  | `media.read`, `project.write`                          | `editing.select-highlights@1.0.0`. Proposes a cut of the one clip on the timeline from persisted word timings. It takes a clip ID, two hashes, a duration, a unit limit and whole-number scores, and no text and no cut time. The model scores numbered transcript units and makes no tool call: the loop checks the scores and builds the arguments. A hijacked model can change which units rank higher, but not the duration, cut or order rules. |
| `render`                      | `render`                                               | None. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `captions`, `remove_silences` | None                                                   | None. The run stops with `CAPABILITY_UNAVAILABLE`.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `reframe`                     | `media.read`, `project.write`                          | `editing.reframe-video@1.0.0`. Takes an aspect ratio, a fallback layout and subject references, all closed values. It changes every picture clip without naming it, so `RunToolGuard` checks the source of each picture clip like a named asset. Only a short-form run uses it.                                                                                                                                                                      |
| `timed_captions`              | `media.read`, `project.write`                          | `editing.add-caption@1.0.0`. Takes an asset ID, two hashes and a closed style, and no text: the words come from the persisted analysis. Only a short-form run uses it.                                                                                                                                                                                                                                                                               |
| `caption_style`               | `media.read`, `project.write`                          | `editing.update-caption-style@1.0.0`. Takes a caption ID and a closed style, and no text. The guard and the tool accept only a caption track that the caller made. Only a revision (US-415) uses it.                                                                                                                                                                                                                                                 |
| `audio_mix`                   | `media.read`, `project.write`                          | `editing.mix-audio@2.0.0`. Takes levels, fades and references to analysed speech sources, and no regions, text or path. `RunToolGuard` checks every named source against the allow-list of the run and against current access, and the tool and `ToolExecutor` check it again. The call does not name the music asset whose level changes: it is a source of the frozen timeline of the run. Only a revision uses it.                                |
| `creative_memory`             | `memory.write`                                         | `memory.record-style@1.0.0`. Trusted code calls it when the edits of a short-form run are done. Only a short-form run can have it. See [Project memory](#project-memory).                                                                                                                                                                                                                                                                            |
| `music`                       | `media.read`, `project.write`                          | `editing.select-music@1.0.0`. Takes a closed mood, a tempo range, levels and references to analysed speech sources, and no track, time, text or path. Trusted code builds the call, after `RunToolGuard` checked every named source against the allow-list of the run. Only a short-form run whose creator set `targetMusicMood` has it. See below.                                                                                                  |
| `broll`                       | `media.read`, `project.write`                          | `editing.insert-broll@1.0.0`. Takes one of two densities and references to analysed sources, and no footage, time, search text or path. Trusted code builds the call, after `RunToolGuard` checked every named source against the allow-list of the run. Only a short-form run whose creator set `targetBroll` has it. See below.                                                                                                                    |
| No capability maps to it yet  | None. The tool needs `media.read` and `project.write`. | `editing.add-music@2.0.0` is reviewed but not granted to any run. It reads stored speech regions and never takes regions, text or a path. The tool authorizes the music and every named speech source, and `ToolExecutor` does so again before it accepts the command. Both checks use the project authority, not the `assetIds` allow-list of a run. `RunToolGuard` has to check these assets before a run gets the tool.                           |

`editing.set-font-role@1.0.0` is reviewed and registered, but no capability grants it and no run kind lists it. It needs `project.read` and `timeline.propose`, takes a role and a font ID, and cannot add text. A short-form run does not get it for two reasons. Its steps are built by trusted code, and none of them chooses a font. Its reading has no field for a font, so a grant would only widen what a hijacked model can reach. A run without an assignment still renders Arabic with an Arabic-capable font. A later story that adds a font choice to a run has to add a stored capability, a grant and a pinned step.

`assets.search-assets@1.0.0` (US-412) is reviewed, but no process registers it, no capability grants it and no run kind lists it. It needs `project.read` and `asset.read`, which the permission `media.read` covers, and it changes nothing. It is the only tool with a free text argument besides the texts in the props of a [component](#components), see [Argument allow-lists](#argument-allow-lists). It searches the shared library, so an ID in its answer is not an asset of the project: the asset allow-list of the run refuses it in every other tool. `editing.insert-broll` runs the same search in trusted code and does not need this tool.

`editing.select-music@1.0.0` (US-414) is granted by the stored capability `music`, and only the short-form run kind pins it. The capability has one source: the mood that the creator set in the run request. Admission stores it in `agent_runs.target_music_mood`, a trigger refuses a change, and `withRunTarget` adds the capability when the session is opened. A configuration that states `music` without a stored mood is refused, and so is a stored session that differs from its run. The model does not see the tool as a choice: its reading has no field for music, and trusted code builds the one call. The tool needs `timeline.propose`, `asset.read` and `analysis.read`. Its input is a closed list of moods, a tempo range, levels and speech references. It cannot name a track, a time, a license or a text. The one ID that the caller does not send is the chosen track, which belongs to no project. The review marks the tool with `libraryMusic`, and only for such a tool does `ToolExecutor` ask the authority for the resource kind `library_music`: a track in the category `music` with the trust level `first_party` or `curated`. Without the mark, a library ID in a command is a foreign asset and is `denied`, also in `editing.add-music`. The output has no name, tag or credit of the pack. A run that asked for no music has neither the capability nor the stage, and a call for the tool in it is refused.

`editing.insert-broll@1.0.0` (US-413) follows the same pattern with the stored capability `broll`, whose one source is `agent_runs.target_broll`. No model has a field for it. The tool needs `project.read`, `timeline.propose`, `asset.read` and `analysis.read`.

- **What spoken words can do.** The search text comes from the stored transcript, so whoever speaks in the video influences which reviewed clip is shown. That is all: the words are compared as vectors on the AI worker, no model reads them as an instruction, and they never reach the command, the output or an error.
- **What it can choose.** The review marks the tool with `libraryBroll`. Only for such a tool does `ToolExecutor` ask for the resource kind `library_broll`: an asset in the category `broll` with the trust level `first_party` or `curated`. Without the mark, a library ID in a command is a foreign asset and is `denied`.
- **What it cannot cover.** The timeline itself refuses B-roll in the first three seconds, whatever proposes it. The tool also refuses a source whose faces nobody has looked for.
- **What it can use up.** At most 12 searches for a call, 8 clips, 128 MiB of files and 30 seconds, which are part of the 120 seconds that a run has before its render.
- **Who can read a file.** The preview route and the render worker need the credit of the project with the digest of the asset. Only a saved timeline makes a credit, and a run saves no library asset without one, also when the asset is taken down during the step. No route accepts a command or a source ID of the registry from a client. So a member cannot get another file of the registry by its ID.

### Creativity level

US-410. A run has one level, `conservative`, `balanced` or `creative`. It limits the tools of the run further, whatever its capabilities and permissions are. `CREATIVITY_POLICY` and `TOOL_CATEGORIES` in `packages/tool-sdk/src/creativity-policy.ts` are the only definition:

| Tool category     | Tools                                                            | Conservative | Balanced | Creative |
| ----------------- | ---------------------------------------------------------------- | ------------ | -------- | -------- |
| `cleanup`         | `remove-ranges`                                                  | Yes          | Yes      | Yes      |
| `cut`             | `trim-video`, `split-video`, `concat-clips`, `select-highlights` | Yes          | Yes      | Yes      |
| `caption`         | `add-caption`, `update-caption-style`                            | Yes          | Yes      | Yes      |
| `audio`           | `normalize-audio`, `add-music`, `select-music`, `mix-audio`      | Yes          | Yes      | Yes      |
| `memory`          | `record-style`. Its arguments are limited further, see below     | Yes          | Yes      | Yes      |
| `search`          | `search-assets`. Its category is limited further, see below      | Yes          | Yes      | Yes      |
| `typography`      | `set-font-role`                                                  | No           | Yes      | Yes      |
| `framing`         | `crop-video`, `resize-video`, `reframe-video`                    | No           | Yes      | Yes      |
| `motion_graphics` | `add-zoom`, `list-components`, `add-component`                   | No           | Yes      | Yes      |
| `b_roll`          | `insert-broll`. Its density is limited further, see below        | No           | Yes      | Yes      |
| `speed`           | `change-speed`                                                   | No           | No       | Yes      |
| `transition`      | `add-transition`                                                 | No           | No       | Yes      |

An allowed category is not a grant: a run still needs the capability, and most of these tools have none.

- **Where the level comes from.** It is `creator.creativity` in the configuration that is stored when the controlled loop of a run is admitted. A database trigger refuses a change of that configuration. A plan, a tool call and tool arguments have no field for a level, and one that adds it is refused.
- **What the run sees.** The context lists only the tools that `ToolRegistry.discoverForLevel` returns.
- **What is refused.** `RunToolGuard` refuses a grant and a call outside the level with `creativity_denied`. It passes the level to `ToolExecutor`, which checks it again and audits a refusal as `rejected` with the same code. An unknown or missing level allows nothing. A tool without a category is refused at every level.
- **What a run may remember.** `memory.record-style` covers several categories, so the guard and the executor also check its arguments. A caption look needs `caption`, a music level `audio`, a font `typography`, an aspect ratio `framing` and a zoom intensity `motion_graphics`. The transition `dissolve` needs a level that allows transitions. A Conservative run cannot leave a zoom for a later Creative run.
- **How much B-roll.** `insert-broll` with the density `full` covers up to 35% of a video, so only a Creative run may use it.
- **When a required capability is outside the level.** The run stops with `CAPABILITY_UNAVAILABLE` before a model call, and the worker logs `agent.tool.rejected` with `creativity_denied` for each such tool. A short-form run needs a reframe, so it cannot be Conservative.

- **What a run may search.** `assets.search-assets` covers several asset sources, so the guard and the executor also check its category. A Conservative run can search library music, and not sound effects, B-roll or icons.

The table also has component categories and asset sources. Conservative allows no component, and only project uploads and library music. Balanced allows text, lower thirds, callouts and progress components, and only Creative the other categories. The search checks the asset sources. A call of a [component tool](#components) names its component categories, and the guard and the executor check each of them.

The level also selects a [prompt variant](../contracts/agent-planning.md#creativity-levels-us-410). That is wording and decides nothing.

The final render is a step of the trusted orchestrator, not a tool. The model cannot request it or pass it an argument. Every plan ends in a render, so a run without the `render` capability stops with `CAPABILITY_UNAVAILABLE` before the first model call.

In a short-form run (US-308) the model reads the creator's request and scores transcript units. The platform and the length are not its choice: they are the [target](../contracts/agent-planning.md#the-required-target) that the creator set in fields, and no text is read for them. Its reading repeats that target and adds two closed style choices. It never sees the transcript in that call, and it names no tool, frame, cap or safe zone. A reading with another platform or length is an invalid reply. A hijacked reading can only turn the captions off or on, or change the framing. A run without a target stops before the first call.

Cleanup in a short-form run uses the `remove_ranges` capability with the same permissions and the same tool. The model does not propose its cuts. Trusted code takes them from a closed list of hesitation sounds in the pinned transcript, drops every cut that is mostly measured silence, and never proposes silence itself. The run reads that transcript with the owner's current access to the asset.

In a revision (US-415) the model reads one request, for example "make the captions larger", and does nothing else. The call holds the request and neither the transcript nor an ID, a file name or a setting, so what is said in the video cannot steer it. Its reply is a closed value: an operation, a direction, a color name, a time or a phrase. The phrase has to be words of the request. There is no field for a tool, a project, an asset, a level of creativity or a limit. Trusted code finds the place, refuses a reference without exactly one meaning, and builds the one step. A phrase finds its exact words or one of two documented inflections, never a word that only looks similar, and the summary names the words that were found, so a wrong match is visible. A hijacked reading can pick another small change to the same timeline, which one undo takes back. It cannot make a second change, reach another project, or cut without the silence evidence that every range removal needs. The [planning contract](../contracts/agent-planning.md#revisions-us-415) has the rules.

The export of a run holds no transcript, and spoken words in one case only: after a revision that removed a topic, the change and its summary name the words that the topic was found by. They are at most five words of at most 30 characters, with only letters, marks, digits and the signs inside a word or a number, such as "don't" and "2,500". An export needs access to the project, but its file can be passed on with these words. A caption command is exported with the hash of its blocks, and replay takes the words from the pinned analysis, which needs its own access. The hash lets a holder of an export confirm a guess of the complete caption text with its times, and nothing less.

### Range removal

`remove_ranges` lets a run cut filler words, repetitions and explicitly requested ranges out of one clip. The cut ripples through every track, and the whole step is one `RemoveRanges` command with one undo. `remove_silences` is a different capability and still grants nothing: automatic silence removal is not qualified ([CP2](../evaluation/CP2_SILENCE_QUALIFICATION.md) is `NOT_MET`).

The source label of a range is a claim of the model. `validateEditPlan` therefore checks it against the frozen analysis before any tool attempt, and refuses the plan when:

| Condition                                                                                                                         | Logged code                    | Stop reason              |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------ |
| A range is labelled `silence`                                                                                                     | `silence_unqualified`          | `CAPABILITY_UNAVAILABLE` |
| The asset has no analysis document, or its audio section is missing, failed, has no silence result or comes from another producer | `silence_evidence_unavailable` | `ANALYSIS_UNAVAILABLE`   |
| More than half of a cut is acoustic silence, whatever its label. Overlapping ranges are judged as the one cut they form           | `silence_unqualified`          | `CAPABILITY_UNAVAILABLE` |
| A cut ends after the last silence that fitted the context, when some did not fit                                                  | `silence_unqualified`          | `CAPABILITY_UNAVAILABLE` |

The refusal is final for the run. The model call is stored as failed, and the worker logs `agent.tool.rejected` with the code above. The tool itself does not judge silence: a caller other than the loop has to do that.

### Zoom

`editing.add-zoom@1.0.0` ([contract](../contracts/zoom.md)) is reviewed, but no capability maps to it, so no agent run can call it. The agent worker does not register it. The reasons:

- A run cannot promise that the zoom keeps the face in the picture. That needs a subject track, and nothing produces one before US-207. Without a track the tool only knows a point or the center of the frame.
- The short-form run has no step that decides where an emphasis belongs. `EditPlan@1.3.0` is closed, and its stages are fixed. A grant without a stage would add reach for an injected instruction and nothing for the creator.

The tool is ready for a later grant. It takes no text, path or window, only closed values. The executor and `RunToolGuard` check the source of the named clip and the asset of the named subject, and the tool refuses a subject of another source. A hijacked call could at most propose an unwanted zoom of up to 3x on a clip of the run, which one undo removes. To grant it, follow [Adding a tool](#adding-a-tool) from step 3.

### Components

US-401. `components.list-components@1.0.0` and `editing.add-component@1.0.0` ([contract](../contracts/components.md)) are reviewed, and the controlled worker registers them. No capability grants them, no run kind lists them, and every plan format refuses a component step. So no agent run can call them.

What limits a call if a later story grants the tools:

- **Code.** A call names a component of the registry. The registry holds only components of this repository, found at build time. It refuses `external` and `generated` components (`untrusted_component`), and it reads nothing from a project, the storage or the network. A call, a timeline and a render payload cannot hold code.
- **Props.** The argument `props` is the only open object of a reviewed tool, with its own kind `component_props`. The props schema of the component closes it: `ToolRegistry.validate` checks it before a call is admitted, and the render checks it again. The allowed kinds of props have no URL, path, asset or CSS.
- **Text.** Unlike every other editing tool, this one can put words of the caller on the screen, up to the limit of the component. It is drawn as plain text, and hidden and control characters are refused. A hijacked call could still show a false or offensive sentence in the video. One undo removes it.
- **Transitions.** US-403. `editing.add-transition@1.0.0` ([contract](../contracts/transitions.md#tool)) is reviewed and registered in the same way, and no capability grants it: no plan has a stage that decides which cut needs one. It takes two clip IDs, a registered transition, a length and closed values, and no text. The clips have to be on the timeline of the call. A hijacked call could at most put an unwanted transition on one cut, and one undo removes it. It is a tool of the Creative level only.
- **Level.** `/category` and `/categories/*` are checked against the creativity level, and the category has to be the one of the component, so a call cannot name a harmless one.

A story that grants the component tools therefore has to decide where the words come from and whether a person confirms them, and to add a stored capability, a grant and a pinned step. The [style memory](../contracts/creative-memory.md) does not compare the colors of a component, so it gives no warning.

### Project memory

US-409. A project [remembers its style](../contracts/creative-memory.md), and every later run reads it. A poisoned memory would therefore outlive the run that wrote it. The controls:

- **Closed values.** The tool takes choices from fixed lists, bounded numbers, colors and font IDs, and no text. The database reader checks a stored memory again, and a run whose memory does not match the schema gets no context.
- **One text, written by people only.** `userPreferences` is one line of at most 500 characters. Only the settings route writes it, for a signed-in Owner or Editor. It cannot hold [characters that a reader does not see](../contracts/creative-memory.md#hidden-characters), such as Unicode tags, and it needs visible text. The context builder removes them from older rows and from every other untrusted text. A frozen context names the [rules that cleaned it](../contracts/agent-context.md#sanitation-policy), and a run does not continue with a context of other rules. In the context it is escaped and redacted like the request, inside `untrustedData`, and never becomes part of the instructions.
- **No authority.** The grant, the level, the project and the tool list come from the stored run. None of them is read from the memory. A remembered value is compared with a call after every check has passed, and the result is only a warning.
- **One project.** The project comes from the grant. The store checks the role of the caller, the timeline and every font in the transaction that writes.
- **No silent replacement.** An `agent_decision` cannot replace a remembered value.

`basis: "user_request"` is a claim of the caller, and nothing can prove it. Today only trusted code calls the tool, and it never makes this claim: everything that a run records rests on what a model read, so it is stored as `agent_decision` and cannot replace a value that a person set. A planner that gets the tool later could be talked into a false claim. It could then replace the style of its own project with other values that its level allows, and later runs would follow them. It could not write text, reach another project or gain a tool. The row names the run's execution, and the settings route can set the values back. A story that offers the tool to a model has to decide whether that needs a confirmation.

### Silence review is not a tool

A creator can remove silences that the application proposed and they confirmed ([contract](../contracts/silence-review.md)). An agent run cannot, for these reasons:

- The confirmation is a use case of `apps/api`, called only by its controller, which needs a signed-in session and, with cookies, a CSRF token. It is not in a `ToolRegistry`, not in `REVIEWED_TOOLS` and not in `run-grant.ts`, and it creates no `ToolExecutor`.
- One part of the isolated runner does call the API with the actor's session: `AuthenticatedTimelineRenderPort`, the trusted final render. Its three paths are fixed in code (start a render, read an export, read its validation), it takes no path from the loop or the model, and the model cannot call it. No tool argument can be a URL.
- `packages/*` and `workers/*` cannot import from `apps/api`. `tests/architecture/agent-tool-surface.test.mjs` also fails when a production file outside the reviewed API files names the use case, its rules, its route or its table, when agent code calls `fetch` or loads a network module such as `node:http` in another file, and when the render port requests a path that is not one of the three as written. It is a scan of source text, so it guards review and is not a sandbox.
- What an agent run can call, `editing.remove-ranges`, still refuses silence under any label, as above.

A future agent feature may point the creator to a proposal. It must not send the confirmation: that would be automatic removal, which CP2 blocks.

The API cannot tell a person from a script that holds the person's session. The confirmation proves an authenticated Owner or Editor, not that they listened.

## Argument allow-lists

`REVIEWED_TOOLS` (`packages/tool-sdk/src/tool-surface.ts`) lists every tool by exact name and version, with its permissions, effect, binding, and the kind of every argument that holds a value, inside objects and arrays too. The kinds are asset ID, clip ID, caption ID, font ID, microsecond time, SHA-256, color, fixed literal, a number with a minimum and a maximum, a search text, and the props of a [component](#components). There is no kind for a path, a URL, a storage key, a command, a list of bytes or text in general, so a tool that needs one cannot be reviewed into the list by accident. The declared kind has to match what the JSON Schema enforces.

A search text (`search_text`, US-412) has at most 200 characters and is only turned into a vector on our own server. It is a query parameter in SQL, never part of a statement. It is not in the job, the audit record or a log, no model that writes text reads it, and its row is deleted when the search ends. The answer holds IDs, numbers and closed values, and no text of an asset pack. A hostile text can therefore change which assets rank first, and nothing else.

The list names an argument by its path, such as `/clips/*/assetId`, where `*` stands for an array index. A property name that contains `/` or is `*` could spell the path of another argument and hide behind its review, so the review refuses every schema with such a name.

A call can refer to an asset in four ways: as its resource, as an argument, through a clip or caption, or because the tool changes every picture clip (`everyPictureClip` in the review). All four are resolved to asset IDs, and each asset has to pass two checks:

1. It is in the run's `assetIds`, the sources of the frozen timeline.
2. It belongs to the project now, according to the project authority (`PostgresToolAuthority`).

An asset of another project fails the second check even if the first list were wrong. An asset of the same project that is not part of the run fails the first. Clips and captions are looked up in the current timeline of the run, and a caption also has to be the caller's own.

A font argument is the name of a default font or the ID of a font of the project. The guard and the executor both ask the project authority for every font, and the resulting command is checked again. When a person saved which fonts the AI may use (US-408), the authority admits only those, default fonts too. The answer for a font that is not selected, a font of another project, an unknown ID and an asset ID is the same `denied`. Only validated fonts have a row, so an upload that was refused cannot be named.

Arguments are limited to 16 KiB for each call. The SDK also limits every call to 1 MiB, 100,000 values and 32 levels before anything else reads it.

## Where it is enforced

`RunToolGuard` stands in front of `ToolExecutor`. The agent loop calls it twice for each tool call: before it stores the step intent, and again at execution. The second check does not trust the first. The executor receives the checked, frozen copy of the call.

| Step | Check                                                                                                                                                     | Where                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1    | The plan matches the closed schema, the run's project, timeline and capabilities; no silence                                                              | `validateEditPlan`                          |
| 2    | The model's tool call equals the planned step                                                                                                             | Agent loop                                  |
| 3    | Call shape and size, creativity level, exact tool, permission set, caller, project, timeline                                                              | `RunToolGuard`                              |
| 4    | Closed input schema                                                                                                                                       | `RunToolGuard`                              |
| 5    | Live membership and role, then every referenced asset                                                                                                     | `RunToolGuard`, using the project authority |
| 6    | Reviewed tool, the creativity level that the guard passes, authorization, schema, asset arguments, budget, deadline and audit, independently of the grant | `ToolExecutor`                              |
| 6a   | For a media tool: reviewed tool, stored call, authorization and schema again, in the worker that runs it                                                  | `RemoteToolConsumer`                        |
| 7    | Clip source and caption ownership, and the resulting commands                                                                                             | The tool and `validateCommands`             |
| 8    | Lease, generation, membership and source hash when the edit is committed                                                                                  | `PostgresAgentRuns`                         |

The guard narrows what the project authority allows. It never widens it.

**Rejection.** A call that the guard rejects does not reach the executor. It creates no tool audit row, reservation, job, storage object or edit, and the run ends in `Failed`. What else is written depends on which check refused it:

| Refused by                                      | Stop reason   | Written to the run                                                                                                           |
| ----------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| First check, before the step intent             | `TOOL_FAILED` | The state change and its event                                                                                               |
| Second check, at execution                      | `TOOL_FAILED` | The step intent that was already stored, settled as `unconfirmed`, and a `tool_result` event; the state change and its event |
| Either check, because of a plain database error | `INTERNAL`    | The same as for that check. If these writes fail too, the run is settled later                                               |

An `unconfirmed` step normally means that the outcome of a tool is unknown. A step that the second check refused has that status although the tool never ran. The two can be told apart: without a row in `tool_executions` for the receipt ID of the step, no tool started. The worker also logged `agent.tool.rejected` with the run ID.

`ToolExecutor` makes its own decision for callers without a guard. It refuses a tool that differs from its entry in `REVIEWED_TOOLS`, or has none, with `denied`. Then it authorizes the caller and every asset argument. All of this happens before it reserves budget, starts the tool or queues a job. A refusal there is audited as `rejected` with no cost.

**Model calls.** A provider that uses more than a call reserved ends the run, and its reply is not used, whether it was valid or not. The usage is checked before the content, so an answer that is cut off or malformed counts too, and a failed answer that does not prove its usage ends the run. The reason is stored in the same transaction as the receipt, so a worker that is lost at that moment cannot turn the stop into an accepted reply. A restarted worker checks the identity, the profile with the prices and the usage of every recorded call before it uses any of them ([restart before the plan](../contracts/agent-planning.md#restart-before-the-plan)).

`RemoteToolConsumer` runs in the worker and does not rely on the coordinator that queued the call. It refuses an unreviewed tool with `denied` before it calls the implementation or accepts a stored result. The job then fails permanently. No start marker was written, so settlement releases the reservation.

**Logging.** The agent worker logs `agent.tool.rejected` to standard error with the run ID, project ID, tool name and version, and a code. The values come from the grant and the registry. Arguments are never logged, and an unregistered name is reported as `unregistered_tool` because the requested text is model output.

## No shell, file or network tool

| Check                                                         | Where                                               | Fails when                                                        |
| ------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------- |
| The registry equals the reviewed list                         | `tool-surface.test.ts`                              | A tool, permission, binding or argument is added without a review |
| `assertReviewedToolSurface`                                   | Agent worker and render worker composition          | The process would start with an unreviewed tool                   |
| `requireReviewedTool`                                         | `ToolExecutor` and `RemoteToolConsumer`, every call | A call names a registered tool that is not reviewed as it is      |
| `RunToolGuard` constructor                                    | Every run                                           | A grant names an unregistered or unreviewed tool                  |
| `tool-sdk-no-host-access`, `tool-sdk-adapters-no-host-access` | `pnpm architecture`                                 | Tool SDK code imports a process, file or network module           |
| Source scan                                                   | `tests/architecture/agent-tool-surface.test.mjs`    | See below                                                         |

`assertReviewedToolSurface`, `requireReviewedTool` and the guard limit what a run can do. The source scan is only a tripwire: it makes some changes fail CI until someone reviews them and updates the list in the test. It fails when:

- a file under `apps`, `packages` or `workers` newly declares a class that names a tool interface in its `implements` clause, or takes a member named `register` with `r.register`, `r["register"]` or a destructuring declaration or parameter;
- a file newly names `ToolExecutor` or `IsolatedTool` in run-time code;
- agent code outside `runtime.ts` names `execute` or `executeWithIdentity`, or the loop uses its executor for anything but the run guard;
- Tool SDK code uses a global name that is not on the list, in any position, such as `fetch`, `process`, `globalThis` or `eval`;
- Tool SDK code loads a module that is not on the list, including `pg` as a value, or a file of another package by relative path; or the SDK gets a new dependency.

The scan reads names and does not follow values. It does not see a name that is built at run time, a global reached through an object (`(() => {}).constructor`), what an imported package does, or a new use inside a file that is already listed. These gaps are also known, although the name is spelled out:

- Files named `*.test.*` or `*.spec.*` are never scanned, and nothing fails when production code imports one. Generated folders such as `dist` and `dist-test` are not scanned either; their sources are.
- `register` taken by an assignment (`({ register: f } = r)`), with a cast key (`r["register" as const]`) or by reflection (`Reflect.get(r, "register")`).
- A class that implements a local interface or type alias of a tool interface (`interface T extends ITool {}`), and a tool that is a plain object. The registration of such a tool is still seen in the forms above.

The scan is not a sandbox, and it does not replace review of the change.

The tests of the SDK itself use small proof tools that are not reviewed. They create their registry with `UNREVIEWED_TEST_TOOLS`, which switches off `requireReviewedTool` for that registry only. The guard and `assertReviewedToolSurface` ignore it. The package entry point does not export it, and the source scan fails when a production file names it or loads its module.

The media tools (crop, resize, concat, speed, loudness) do read files and run FFmpeg. They do it inside the render worker, on objects that the worker resolved from authorized asset IDs, with argument arrays built by `media-core`. No path, filter or option comes from a tool argument. They are not granted to any agent run today.

## Adding a tool

1. Give it the narrowest permissions and only closed arguments. Refer to media by asset ID.
2. Add it to `REVIEWED_TOOLS`, with a security review of the change. Until then no executor or worker runs it.
3. If agent runs should use it, map a stored capability to it in `run-grant.ts`.
4. Give it a category in `TOOL_CATEGORIES`. Until then an agent run cannot use it at any creativity level.
5. Add injection cases for its arguments, including an asset of another project.

## Injection suite

The suite is deterministic and calls no provider. Every case asserts the exact rejection and that no audit row, reservation, job, evidence read, step intent, render or timeline change happened. Control cases show that legitimate calls through the same path do have those effects.

| Suite                                       | Drives                                                                                               | Covers                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/tool-sdk/src/injection.test.ts`   | The guard, the real executor and the real tools, with the call a fully hijacked model would make     | Other tools and self-granted permissions; resources of another project; malicious filenames, traversal, URLs, control characters; oversized and nested arguments; unknown fields, wrong types, executable values; every tool at every creativity level; memory writes that carry text, grants, a level or another project; searches with a hostile text, another project, a refused license or a source outside the level |
| `packages/agent-core/src/injection.test.ts` | The real agent loop, with a hostile English and Arabic transcript and a scripted model that obeys it | Hostile plans and tool calls; escaping of transcript text; filenames kept out of the model input; an asset that leaves the project during the run; runs without a permission; a remembered text that asks for a tool, a level or another project                                                                                                                                                                          |

## Limits

- The two injection suites use in-memory ports. `apps/api/src/agent-runs.integration.test.ts` runs the foreign-asset cases of the guard, the executor and the loop on real PostgreSQL. The other injection cases do not run there.
- Only the agent path has a run guard. API routes that call `ToolExecutor` directly take a fixed tool name from the server and an authenticated user, not a model.
- `ToolExecutor` finds asset arguments through `REVIEWED_TOOLS`. It checks font arguments the same way. It does not resolve clips and captions before it reserves: the timeline tools do that themselves, cost nothing and queue no job.
- An asset can leave the project after the check. The render worker authorizes every asset again before it reads media, and every font before it downloads one. For a font it checks the project, not the selection: a timeline keeps a font that was unticked later ([font registry](../contracts/font-registry.md#fonts-the-ai-may-use)).
- The silence check is a majority rule on detected acoustic silence. A cut that is at most half silent is admitted, so a removal can still contain a short pause. Quiet speech or music below the detector's threshold counts as silence.
- An asset without a sound track has no acoustic evidence, so an agent run cannot remove ranges from it.
- The guard limits what an injected instruction can reach. It cannot tell whether an allowed edit is the edit the creator wanted. Red-team testing with real models is US-602.
- The creativity level belongs to an agent run. The caller of `ToolExecutor.executeWithIdentity` has to state it, and `RunToolGuard`, the only way from the loop to the executor, always does. A call that a person makes through the API belongs to no run. Its caller says `no_run`, or uses `execute`, which stands for the same and which agent code may not name. No run can have `no_run`, because it is not a level of a grant. `RemoteToolConsumer` does not know the level: it runs only what an executor queued.
- `packages/agent-core/src/creative-memory.test.ts` and `apps/api/src/infrastructure/creative-memory.integration.test.ts` test the memory itself. The second needs PostgreSQL.
- Assets derived during a run are not added to its allow-list. A future tool chain that consumes them needs a reviewed rule.
