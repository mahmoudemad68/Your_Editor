# Render and export

## Surfaces

| Web component                         | UI-05 Render and Export frames                                                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExportDialog`                        | H/01–05 `58:25429`, `58:25540`, `58:25661`, `58:25772`, `58:25886`                                                                                   |
| `RenderActivity`, `useRenderTracking` | H/06–09 `58:26002`, `58:26081`, `58:26190`, `58:26261`. H/11–13 `58:26439`, `58:26529`, `58:26610`. H/15, H/22–23 `58:26728`, `65:28116`, `65:28202` |
| `ExportReceipt`                       | H/10, H/14, H/16 `58:26327`, `58:26668`, `58:26853`. H/19–21 `58:27149`, `60:27888`, `60:27979`                                                      |
| `RenderWorkspace`, `RenderHistory`    | H/17–18 `58:26975`, `58:27084`                                                                                                                       |

Section H starts at [Figma node 58:25428](https://www.figma.com/design/LyPuHjuwdc6JRU5lIBdPuL?node-id=58-25428).

## Live and demo behavior

| Surface                | Live                                                                                                                                                                                                                                                                                                                               | Demo                                                                                                                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start                  | Existing `exports.startRender` submits the saved timeline ID, state hash and request identity. The saved composition supplies resolution and aspect. Output uses MP4 with H.264 and AAC where audio is present. The service selects quality. Saved captions are burned in.                                                         | The Reels and Preview presets, aspect, quality, and burn-in/sidecar selection are simulated. The result action serves a prepared synthetic clip and optional sample SRT/VTT.                                                                            |
| Admission              | A missing saved snapshot, unsaved draft, missing or uninspected source, stale hash, active render or viewer role blocks admission when known. The backend retains the authoritative validation and authorization.                                                                                                                  | Uses the same admission components and the isolated B2 fixture script.                                                                                                                                                                                  |
| Activity               | The existing project job stream supplies reported progress. Only `render.remotion` events for the project, job and current attempt drive the bar. Per-job reads reconcile status on connect and after state changes and periodically cover transport gaps. The current stream schema does not carry ETA.                           | The B2 adapter supplies queued, running and terminal states. The estimate is illustrative and marked simulated.                                                                                                                                         |
| Cancellation and retry | Confirmation is separate from the cancellation request. A successful cancellation request leaves an active job pending until the service confirms a terminal state. A completed job can win the race. Retry reopens admission and creates a new request after an accepted job. Uncertain admission preserves its request identity. | Same controls, using the B2 scripted job. The failure scenario continues to fail on subsequent scripted renders.                                                                                                                                        |
| Receipt                | Completion comes from the render job. `Open export` requests a short-lived authorized preview and download. Links stay in component memory and can be refreshed. A download click confirms the request only.                                                                                                                       | `Open export` requires the completed sample result. The fixture is a five-second, 360 × 640 synthetic title card with silent AAC. Preset resolutions are simulated.                                                                                     |
| Integrity              | The UI describes the saved timeline contents and shows only known version/duration metadata. The detailed validation API has no same-origin web path.                                                                                                                                                                              | The receipt describes the prepared sample. The demonstration does not produce a render validation report.                                                                                                                                               |
| History                | `/projects/:projectId/renders` shows that project-wide live history is unavailable. `?job=:jobId` opens an individual job. `?timeline=:timelineId` opens the same page with an authorized saved timeline and an export entry.                                                                                                      | `/demo/projects/:demoId/renders` lists the sample jobs in the active demo project workspace. The demo project layout keeps the B2 provider across client navigation. The page and sample download routes require exactly `EDITAGENT_DEMO_MODE=enabled`. |

The two prepared clips under `presentation/export/samples` are authored synthetic fixture media. FFmpeg generated them from a solid-color title card and silent audio. The captioned variant displays the same authored cue as the sidecar. The route serves only explicit fixture names from a known, enabled demo project. The demo adapter’s result still contains no live URL or source asset identity.

## Editor integration

Mount the components inside the existing `WorkspaceProvider`. No transport, new SSE instance, browser global, or live/demo toggle is needed at the editor entry.

- `ExportFlow` owns dialog admission, request identity, and tracking after a submission. Pass `projectId`, `projectName`, the **persisted** `EditorTimeline | null`, and `canRender`. Pass `locale="ar"` for Arabic, and update `blockers` from the editor’s draft and media state (`unsaved`, `missingMedia`, `checkMedia`, `conflict`). The dialog also derives an absent timeline, viewer permission and an active render.
- Use `trigger={(open) => …}` to wire the editor export button. In Live use the accessible name **Render saved timeline** where existing browser workflows depend on it. The dialog’s confirmation button is **Start render**. The dialog manages modal focus and restores focus to the invoking control.
- Use `renderActivity={(activity) => …}` to put the region inside an activity drawer. Keep its subtree mounted as the drawer closes to retain the in-flight cancellation and receipt state. `onRenderAccepted(job)` can select the drawer’s export activity on admission. `onConflict()` can notify the editor that the saved snapshot should be reloaded. Supply a `historyHref` or `onHistory` to navigate from the activity.
- `RenderActivity` can also track an existing `jobId` under the same provider. Pass `canCancel` only for owners or editors. A retry callback should route through `ExportFlow` with the current saved snapshot. The activity exposes the region **Export job**, `data-export-job-id`, the completed status **Completed**, **Open export**, the video label **Rendered export**, and **Download MP4** for existing browser workflows. B3 owns the entry, caller and spec changes needed to open the new dialog.
- Use Next.js `Link` for navigation within a demo project so the layouts can retain the existing in-memory demo job state.

## Graphify impact

- `job-progress.tsx` fans out to media upload, the project screen, and the inspection job tests. It keeps its existing `MediaJobProgress` API and behavior. The export tracker uses the same workspace-provided `ProjectJobEventStream`.
- `TimelineExports` and its controller own live start/read/cancel/download/validation. The editor proxy owns the same-origin allowlist. The job proxy also serves media subscribers. These server implementations remain in use.
- `RendersPage` was an isolated route placeholder. The demo exports workspace now shares the B2 provider for the project layout. Existing per-page demo wrappers reuse that provider for the same scenario.
- `ManualEditor` is entered from the editor page and exercised by the workspace route and manual editor tests. The orchestrator owns integration with B3.

## Design differences and gaps

- The dialog uses source values in read-only rows, with a callout for unavailable live options. The demo options are native selects.
- Activity and history use the export route’s navigation and omit the stand-alone Media destination, which has no list route on B2. The shared editor and activity drawer integration is pending. Live history has no server list. Known jobs can still be tracked and downloaded.
- Live estimates remain indeterminate and a stage only advances as far as the reported values justify. The live API omits detailed failure reasons and the validation receipt. The UI shows the stream’s safe processing failure when received, or says no detail was available.
- The sample history is empty before the first render. Demo history and each job’s caption choice last for the project provider’s lifetime. A full reload creates a fresh sample workspace.
- The current sign-in return-target allowlist keeps the live renders pathname and drops the query. An expired session can return to the history page, from which the user can reopen the job link.
- Standalone activity reached by a job link may lack saved timeline metadata. Its receipt displays saved version and duration only when the current UI submitted that exact snapshot. Retry from an individually opened live job leads back to the editor to choose a saved version.
- On the B2 base, the standalone render page reads direction and theme from the document. The Arabic demo opens in Arabic by default. The editor can explicitly pass its current locale. B4 applies the account preference to the document root.

## Verification

| Command                                                        | Result                                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                               | Exit 0                                                                                     |
| `pnpm --filter @editagent/web typecheck`                       | Exit 0                                                                                     |
| `pnpm --filter @editagent/web test`                            | Exit 0, 215 passed                                                                         |
| `pnpm --filter @editagent/web build`                           | Initial exit 1 with the pinned Next 16.4.1 `SecurityFatalError`. Identical retry exited 0. |
| `pnpm exec turbo run build --filter='!@editagent/web'`         | Exit 0, 13 successful targets                                                              |
| `pnpm architecture`                                            | Exit 0 following the dependency build                                                      |
| `pnpm exec prettier --check --ignore-unknown` on changed paths | Exit 0                                                                                     |
| `pnpm exec eslint apps/web --max-warnings=0`                   | Exit 0                                                                                     |
| `pnpm --filter @editagent/web check:api-client`                | Exit 0. Generated client diff is empty.                                                    |

The production build ran with `next start`. Chromium exercised live flows through a mock upstream and demo flows through the B2 adapters. The browser verified keyboard focus containment and return, one active SSE connection, cancellation and failure, authorized-link refresh and expiry, MP4 and VTT file contents, no live requests during demo navigation, RTL, light, 390 px, and real 404 status for a wrongly cased demo flag. The axe report has zero violations across 22 states. Axe also requested manual checks for the Radix confirmation focus and for captions in live media. Keyboard automation covered the former. Live media caption availability depends on the saved timeline.

Chromium 159 and Firefox 151 passed the dialog and focus-return smoke at 1440, 1280, 1024, 768 and 390 px. Playwright could not launch WebKit on this host because required GTK and GStreamer libraries are missing.

Evidence is in `.local/ui-program/evidence/ui-b8/` in the shared project checkout. It includes 23 screenshots, the axe report, browser logs and reproduction scripts. No graduation-demo, caption-demo, or walking-skeleton Playwright spec was edited. The full production-stack browser suites were outside this mock-upstream run.
