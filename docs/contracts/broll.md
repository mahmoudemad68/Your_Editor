# B-roll (US-413)

`editing.insert-broll` puts licensed footage over what the speaker talks about. It reads the stored transcript and face detections, searches the [asset registry](asset-registry.md) by meaning, and proposes one overlay track. A creator asks for it with a short-form run.

## Rules of the timeline

Code: `packages/domain/src/modules/editing/broll.ts` and `commands.ts`. The timeline checks these rules itself, so no tool, edit or stored document can break them.

- All B-roll is on one overlay track of its own, which `brollV1.trackId` names.
- No clip of it starts before `brollV1.hookEndUs`. This is at least 3 s, and a document or a command with less is refused.
- A clip lasts 2 s to 4 s when it is added, and a timeline has at most 8.
- It has the lowest level, -60 dB. Nobody asked to hear the sound of the footage.
- A still picture needs a move, see [Ken Burns](#ken-burns).

A later cut moves clips to the left. What it moves over the hook is cropped, and a clip of which less than 1 s would be left is removed. When none is left, the track and `brollV1` go with it. A clip cannot be moved to another track. Undo restores all of it.

The command `AddBroll` has `schemaVersion` 9, and a document with B-roll has version 1.8.0: `project-v1_8`, `edit-history-v1_8` and `edit-command-v9`. It can also hold [components](components.md) and everything else of the earlier versions. Documents without B-roll keep their earlier version, and one with a [transition plugin](transitions.md) is 1.9.0 and keeps its B-roll. A second `AddBroll` replaces the first.

## Tool

`editing.insert-broll@1.0.0`, `packages/tool-sdk/src/broll-tool.ts`.

| Input     | Rule                                                                                         |
| --------- | -------------------------------------------------------------------------------------------- |
| `density` | `light` or `full`. Only a Creative run may use `full`                                        |
| `sources` | Every video that the timeline shows, 1 to 8, each with its source hash and its analysis hash |

The caller cannot name footage, a time, a search text or a license. Every shown video needs evidence, because without it nobody knows whether a hook or a face is covered. A source whose analysis has not looked for faces is refused.

### Which moments

`packages/domain/src/modules/editing/broll-placement.ts` and `broll-faces.ts`. Times are those of the finished cut, and only words that it still says count.

- **Hook.** The first 3 s of speech, or the whole first phrase when it is longer. A video that starts with silence is therefore protected for longer.
- **Topic.** A phrase ends with a sentence, at a pause, or after 6 s. Its keywords are its words without filler and function words, in English and Arabic. A phrase needs two of them. One with more keywords, and with keywords that come up again elsewhere, goes first.
- **Faces.** Two moments stay visible: a face that appears after at least 1 s without one, for 1.5 s, and a close-up. A close-up is a face of at least 35% of the height of the frame that is also 1.25 times as high as usual in this video. Someone who talks to the camera all the time is therefore covered, which is the purpose of B-roll.
- **Other overlays and graphics**, and the last second of the video, stay visible.
- At most 12 moments, with one search each.

### Which footage

- `first_party` and `curated` assets of the category `broll` only. No person looks at the picture before it is in the video, and nobody reviewed the claims of an `untrusted` pack. The [license rules](asset-registry.md#licenses) of today apply.
- A match needs a score of at least 0.4, see [Relevance](#relevance). Without one the moment stays as it is.
- Footage in the shape of the frame comes before footage that has to be cropped. It fills the frame, and its middle is shown, which is the part that the search has looked at.
- Every asset is shown once. All files together have at most 128 MiB.

| Density | Part of the video that may be covered | Between two clips | Clips |
| ------- | ------------------------------------- | ----------------- | ----- |
| `light` | 20%                                   | 6 s               | 4     |
| `full`  | 35%                                   | 3 s               | 8     |

Everything after the search follows from the arguments and the evidence, so the same request on the same registry gives the same clips. When nothing can be placed, the tool gives `broll_no_match` and changes nothing.

### Ken Burns

A still picture gets one [zoom](zoom.md) to 1.12 in its center for the whole time that it is shown. The renderer evaluates it from the time of the frame, so two renders show the same move.

**The registry cannot hold a still picture yet.** The category `image` has no validator, and the category `broll` accepts only video. The rule, the tool and the renderer support pictures, and their tests cover them. A real run shows moving footage only, until a story adds an importer for pictures.

## How a creator gets B-roll

The short-form form has a checkbox "Add B-roll". It is in the "AI assistant" tab of the editor for the first run of a timeline, and beside "Run again" for a later one. The checkbox sets the field `targetBroll` of the [run request](agent-runs.md#admission-and-state). It is off at the start. The wish is stored with the run, never changes, and gives the run the capability `broll`. The [B-roll stage](agent-planning.md#b-roll) runs after the captions and before the music. Its density follows the creativity level: `full` for Creative and `light` for Balanced. A Conservative run cannot have B-roll.

No model has a part in it. The search uses the two embedding models of [US-412](asset-registry.md#models) on the CPU of the AI worker, so no word leaves the installation. When that worker does not run, the search takes until the time limit of the tool, 30 s, and the run goes on without B-roll. These 30 s are part of the 120 s that a run has before its render.

## License and credit

- The executor accepts an asset of the registry only in a command of a tool that the review marks with `libraryBroll`, and only with the category and trust levels above.
- Saving the timeline records the [credit of the project](asset-registry.md#credits-of-a-project-us-414) in the same transaction.
- The same transaction reads the assets again and locks them until it commits. When one was taken down after the tool chose it, nothing of the step is saved: the run goes on without B-roll, its view says `tool_rejected`, and the log of the worker has the code `library_asset_withdrawn`. So no timeline shows footage without its credit.
- The render worker reads the file only when the project has that credit with the same digest and the registry still has the asset. After a takedown such a render fails. The credit stays.
- The preview route `/projects/{id}/media/{assetId}/preview` answers for B-roll with a credit of the project too. The registry has no proxies, so the browser gets the file itself.

Nothing shows the credits to a person yet, as for music.

## Relevance

The score is the sum of two cosines, so a limit holds only for the models it was measured with. It was measured with the pinned models and the 50 clips of the starter pack, on 30 phrases: 14 that name something in the pack (8 English, 6 Arabic) and 16 that do not (10 and 6). The author of the change wrote the phrases and marked them before the run.

| Search text                      | Lowest best score of a fitting phrase | Highest score of an unfitting one |
| -------------------------------- | ------------------------------------- | --------------------------------- |
| The keywords of the phrase       | 0.444                                 | 0.350                             |
| The whole phrase, for comparison | 0.391                                 | 0.390                             |

With keywords the first result was right in 14 of 14. The limit of 0.4 lies between the two groups. This is a small sample on abstract footage, and not evidence for a real pack. Measure again after a change of a model, and before a curated pack goes live.

## Tests

- `broll.test.ts` in the domain covers the rules, the moments and the placement, also in Arabic.
- `broll-tool.test.ts` and `injection.test.ts` in the Tool SDK cover the input, the authority and hostile text in a transcript.
- `apps/api/src/agent-runs.integration.test.ts` runs a targeted run over HTTP, PostgreSQL and the shipped worker, with recorded model replies and recorded vectors.
- `tests/integration/broll-render.test.mjs` runs the tool and the real composition in Chrome and measures every frame of the MP4. It needs FFmpeg and Chrome.

## Limits

- A [revision](agent-planning.md) cannot add, change or remove B-roll. A new run replaces it, and undo removes it.
- After B-roll, a run cannot reframe or zoom the timeline: both change every picture clip, and footage of the registry is not media of the project.
- Topics come from words alone. A phrase in a figure of speech ("a sea of paperwork") can get footage of the sea.
- The registry does not restrict codecs, so a browser may not play a file that the renderer can read. The preview is then empty, and the export is right.
- The `pnpm render:test` run with the production images does not contain B-roll.
