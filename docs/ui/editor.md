# Editor workspace (UI-B3)

The video editor at `/projects/[projectId]/editor?media=…&timeline=…` (live) and `/demo/projects/[demoId]/editor` (demo). Both routes render the same `EditorWorkspace`. The live route wraps it in `ProtectedSession` and gets its ports from `ManualEditor` (existing `EditorApi` and job stream, plus the live capability bundle when present). The demo route wraps it in `DemoWorkspaceClient` and gets every port from the demo bundle, with no live fallback.

Figma file `LyPuHjuwdc6JRU5lIBdPuL`. Screens are the UI-03 frames D/01–D/35. Components are the UI-02 editor sets.

## Component map

All files are in `apps/web/src/presentation/editor/` unless noted.

| Component                                                          | File                       | Figma                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace layout, shortcuts, conflict/offline/empty/error states   | `editor-workspace.tsx`     | [D/01 25:2216](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=25-2216), [D/13 27:10545](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=27-10545), [D/14 27:11140](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=27-11140), D/15 27:11727, D/16 27:12245, D/17 27:12569                                                                               |
| Editor state (load, trim, split, render, conflict, undo/redo)      | `use-editor-controller.ts` | D/10 27:8802, D/11 27:9388, D/12 27:9973                                                                                                                                                                                                                                                                                                                                                     |
| Project bar (breadcrumb, save state, undo/redo, preview, export)   | `project-bar.tsx`          | D/01 25:2216, D/10–D/14                                                                                                                                                                                                                                                                                                                                                                      |
| Tool rail and resource panel (media, analysis, captions, assets)   | `resource-panel.tsx`       | D/24 28:11956, D/25 28:12672, D/29 28:15681, D/30 29:14956                                                                                                                                                                                                                                                                                                                                   |
| Preview stage and PlaybackControls                                 | `preview-stage.tsx`        | PlaybackControls [15:2593](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2593), D/27 28:14137                                                                                                                                                                                                                                                                               |
| Timeline, TrackHeader, TimelineRuler, Playhead, TimelineClip       | `timeline.tsx`             | TimelineClip [15:1527](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-1527), TrackHeader [15:2140](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2140), TimelineRuler [15:2259](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2259), Playhead [15:2274](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2274), D/02 27:2727 |
| Clip context menu                                                  | `clip-menu.tsx`            | [D/03 27:3538](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=27-3538)                                                                                                                                                                                                                                                                                                          |
| Inspector, PropertyRow, exact trim and split                       | `inspector.tsx`            | PropertyRow [15:2719](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2719), D/04 27:4376, D/28 28:14867, D/34 29:16179                                                                                                                                                                                                                                                       |
| AI assistant, AI Message, AI Plan step                             | `ai-assistant.tsx`         | AI Message [15:2829](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2829), AI Plan step [15:2996](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=15-2996), D/05–D/09, D/35 29:16981                                                                                                                                                                             |
| Activity and export drawer                                         | `activity-drawer.tsx`      | D/26 28:13364                                                                                                                                                                                                                                                                                                                                                                                |
| Keyboard shortcuts dialog                                          | `shortcuts.tsx`            | D/18 27:12877                                                                                                                                                                                                                                                                                                                                                                                |
| Track lanes and caption placement (pure)                           | `track-model.ts`           | —                                                                                                                                                                                                                                                                                                                                                                                            |
| Time math: µs strings, frames, timecode (pure)                     | `time.ts`                  | —                                                                                                                                                                                                                                                                                                                                                                                            |
| Playhead clock (external store; no React render per frame)         | `preview-clock.ts`         | —                                                                                                                                                                                                                                                                                                                                                                                            |
| Demo entry                                                         | `demo-editor.tsx`          | —                                                                                                                                                                                                                                                                                                                                                                                            |
| Live entry (compatibility export, query params `media`/`timeline`) | `../manual-editor.tsx`     | —                                                                                                                                                                                                                                                                                                                                                                                            |
| Caption add/style/undo (unchanged, gains `onFailure` for 409/412)  | `../caption-controls.tsx`  | D/24 28:11956                                                                                                                                                                                                                                                                                                                                                                                |

Responsive frames: D/21 27:15153 and D/29 (1280), D/22 27:15820, D/30, D/31 (1024), D/23 27:16296, D/32, D/33 (390). Theme and direction: D/19 27:13672 (RTL), D/20 27:14411 (light).

## Live and demo capabilities

The live column lists only what the live `EditorApi` and existing routes do. Everything else is shown as unavailable with a reason.

| Capability                           | Live                                                           | Demo                                                                                      |
| ------------------------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Create single-video timeline         | Yes (`POST /api/projects/:p/editor`)                           | Returns the sample timeline                                                               |
| Trim, split (exact µs, hash-checked) | Yes; 409/412 enters the conflict state                         | Only the prepared trim applies; other edits return "no prepared result"; stale hash → 409 |
| Duplicate, delete, ripple, speed     | Shown disabled: "The live editor has no command for this yet." | Shown disabled: "This sample has no prepared result for that edit."                       |
| Undo / redo                          | Disabled: `NO_BACKEND_API`                                     | Between the original and prepared snapshots, hash-checked                                 |
| Captions add / style / undo          | Yes (existing `CaptionControls`, exact-hash)                   | Read-only cue list; correction is marked planned                                          |
| Render, cancel, download             | Yes                                                            | Simulated job and sample result                                                           |
| AI assistant                         | Unavailable: `PLANNER_NOT_CONFIGURED`, link to `/demo`         | Scripted plan with approval gate, apply, revise, undo; labelled simulated                 |
| Source preview                       | Load on demand through `media.getMediaPreview`                 | No media ships; illustrative CSS frame only                                               |
| Composition preview                  | Disabled (no composition render route)                         | "Composition preview (illustrative)", labelled "Illustrative — not a render" (D4)         |
| Transcript / analysis                | Existing analysis route                                        | Sample analysis                                                                           |
| Audio and font assets, effects       | Unavailable                                                    | Sample lists; effects planned                                                             |
| Activity (runs, renders)             | Unavailable text                                               | In-memory activity                                                                        |
| Project name and role                | `listProjects()`; viewer role makes the editor read-only       | Sample project, role from the fixture                                                     |

Port changes (additive, in `apps/web/src/contracts/`): `AgentPort.approveRun` plus `awaiting-approval` / `needs-approval` statuses and `requireApproval` on prompts; `HistoryPort.undoTimeline` / `redoTimeline`. Live implementations return typed `unavailable`. No live API or BFF behaviour changed.

## Keyboard

Workspace shortcuts work while focus is in the editor and not in a text field, dialog or menu.

| Keys                                                                                                     | Action                                           |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Space                                                                                                    | Play or pause the preview                        |
| `,` `.` (Shift: 10 frames)                                                                               | Previous or next frame                           |
| ← → ↑ ↓ (Shift: 10 frames), Home, End, PgUp/PgDn (one timecode second: the nominal rate in whole frames) | On the timeline scrubber                         |
| S                                                                                                        | Split the selected clip at the playhead          |
| `[` `]`                                                                                                  | Set the trim start or end draft to the playhead  |
| Enter (in a trim or split field)                                                                         | Apply that field                                 |
| Shift+F10, Menu key, right click, `…` button                                                             | Open the clip's actions                          |
| Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z or Ctrl+Y                                                                   | Undo, redo (where the workspace supports it)     |
| ?                                                                                                        | Keyboard shortcuts                               |
| Esc                                                                                                      | Close a menu, dialog or the compact media drawer |

Unavailable actions say why in visible text: Undo and Redo stay focusable (`aria-disabled`) and show the reason in a tooltip on hover or focus, which is also their accessible description; clip menu items show the reason under the item; the inspector, render button and demo plan approval show it next to the disabled control.

Pointer drag on the selected clip's edges only fills the trim draft; applying always goes through "Apply trim".

## Time and integrity

- All times are integer microseconds as decimal strings or `BigInt` (ADR-008). Typed seconds accept up to six decimals and convert without floats (`secondsToUs`).
- Playhead-derived times are frame-snapped with rational mapping: `frameUs` ceils, `frameAt` floors, `snapToFrame` returns the start of the containing frame, and frame steps count frame indexes (`stepFrameIndex`), so they are exact at 30000/1001.
- Timecode labels the frame that contains a time, computed from the frame index with integer math (`timecode`, `nominalFps`, `dropFrames`). The frame field is always below the nominal rate (`ceil(numerator/denominator)`) and every frame has exactly one label.
  - 30000/1001 (29.97) and 60000/1001 (59.94) use SMPTE drop-frame timecode, written `HH:MM:SS;FF` with a semicolon: labels `;00` and `;01` (`;00`–`;03` at 59.94) are skipped at every minute except each tenth, so labels stay aligned with wall-clock time.
  - Every other rate uses non-drop timecode `HH:MM:SS:FF`. At 24000/1001 (23.976) non-drop labels count frames, so they run 0.1 % behind wall-clock time (about 3.6 s per hour), as in other editors.
  - Hours are not wrapped at 24. Values above 2^53 µs stay exact because nothing is converted to a float.
- The timeline scrubber's range input counts frame indexes, not microseconds, so its double-precision value is exact for any duration (2^53 µs is about 2.7 × 10^11 frames at 30 fps) and the playhead time comes back through `frameUs`. Page keys step a whole number of frames, so repeated presses never drift. Only display values use `Number`: clip and playhead positions as percentages, the pointer drag ratio (whose result is frame-snapped in BigInt) and the video element's `currentTime`.
- Every edit sends the loaded `stateSha256`. A 409/412 keeps the draft, blocks further edits, and offers "Review saved version" (read-only comparison) and "Reload saved timeline". Nothing is overwritten silently.
- One editing guard (`edit-guard.ts`, `controller.blockReason`) decides every entry point: S, `[` `]`, Enter in a field, the clip menu, the inspector and drawer buttons, pointer drag, undo/redo, captions, render and the demo plan approval. `mutate` and `step` enforce it again, so no path sends an edit the controls would refuse. It carries the base manual editor's rule (every edit control disabled while a request is in flight or an export is running, captions included) plus conflict, offline, view-only role and a locked video track. A refused action announces its reason in the status region, and the reason is also shown as visible text next to the disabled controls.
- While an export is queued or rendering, nothing may replace the saved state, so the running export always stays in the activity drawer with Cancel. A finished export of an older state is cleared when the state changes.
- Offline: edits are blocked with "Your draft stays on this page and was not saved." No success is claimed.
- The time axis is `dir="ltr"` (`data-time-direction="ltr"`) in every interface direction. Caption text uses `dir="auto"`; Arabic captions get `lang="ar"` and the Arabic font.

## Performance

- The playhead and current time subscribe to `preview-clock` and write a CSS transform or text directly; a playhead move does not re-render the timeline.
- Lanes use `contain: layout paint`; lanes with more than 150 items render only the visible window.
- Job progress uses the existing project job stream, which is shared per project (R10).

## Known gaps and deviations from Figma

- Demo fixtures have one video clip and no audio, text or overlay items, so those lanes show empty-state text. Live timelines also have only video tracks.
- The Figma sample still (24:2214, a synthetic Cairo image) is not shipped. The demo scenarios are podcast, lesson and mixed-language, and the demo ships no media, so the illustrative preview is drawn with CSS.
- The live Source preview loads on demand (signed URL) instead of on page load.
- At 390 px the timeline is a scrubber with a note that full multi-track editing needs a larger screen (D/23); exact trim and split stay available in the inspector.
- Below 80 rem the project bar shows icon-only Undo, Redo and Preview (accessible names unchanged) and hides the state hash.
- The editor page renders full-screen inside `ProtectedSession` instead of `AppShell`, because the project bar replaces the app header.
- Lock, mute, solo and visibility toggles are view state only (they affect the preview and editing guards, not the saved timeline), since the saved timeline has no fields for them.
- Two B1 base defects (Tailwind `space-*` token collision, `:dir(rtl)` rewritten for the scrub slider) are being fixed on the design-system branch; this code does not work around them.
