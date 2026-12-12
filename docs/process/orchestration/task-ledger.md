# Task ledger

One section per development cycle. Each cycle records its DAG, each task's assignment and state, and the evidence behind any state past `IMPLEMENTED`. States and rules are in [AGENTS.md section 2](../../../AGENTS.md#2-workflow-for-every-substantive-request).

---

## Cycle INIT — Orchestration initialization (2026-12-10)

Objective: set up the multi-agent orchestration policy, model routing, skill registry and QA workflow. No product code changes.

Base: `main` at `6918110d4313605c8357de55a019ae76ebfb9c42`. Pre-existing uncommitted Owner changes left untouched: `.gitignore` (ignores `graphify-out/`), `workers/ai-worker/pyproject.toml` and `uv.lock` (redis `<9`).

DAG: INIT-01..INIT-06 (inspection and provisioning, orchestrator) → INIT-07a, INIT-07b, INIT-07c in parallel (subagent checks) → INIT-06 remediation → INIT-07d (QA re-check) → INIT-06 second remediation → INIT-08 (report).

| ID       | Task                                                             | Agent (provider / model / effort)                               | Depends on    | State                                                                   |
| -------- | ---------------------------------------------------------------- | --------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------- |
| INIT-01  | Inspect repo, instructions, git and governance state             | Orchestrator (claudeAgent / claude-opus-5-5 / high)             | —             | COMPLETED                                                               |
| INIT-02  | Resolve models and delegation mechanism                          | Orchestrator                                                    | —             | COMPLETED                                                               |
| INIT-03  | Verify Graphify and refresh graph                                | Orchestrator                                                    | —             | COMPLETED                                                               |
| INIT-04  | Verify modern-web-guidance; pin CLI version                      | Orchestrator                                                    | —             | COMPLETED                                                               |
| INIT-05  | Verify find-skills                                               | Orchestrator                                                    | —             | COMPLETED                                                               |
| INIT-06  | Write AGENTS.md, skill registry, task contract, this ledger      | Orchestrator                                                    | INIT-01..05   | IMPLEMENTED — two QA rounds; round-2 fixes not independently re-checked |
| INIT-07a | Advisor receives task, reads policy, uses graphify               | codex / gpt-6-astra / high                                      | INIT-06       | COMPLETED                                                               |
| INIT-07b | Implementer receives task, uses modern-web-guidance and graphify | codex / gpt-6.2-sol / high                                      | INIT-06       | COMPLETED                                                               |
| INIT-07c | QA receives task, loads skills, audits INIT-06 independently     | claudeAgent / claude-opus-5-5 / high                            | INIT-06       | COMPLETED — PASS_WITH_FINDINGS                                          |
| INIT-07d | QA re-check of INIT-06 remediation                               | claudeAgent / claude-opus-5-5 / high (new thread, not INIT-07c) | INIT-06 fixes | COMPLETED — PASS_WITH_FINDINGS                                          |
| INIT-08  | Initialization report                                            | Orchestrator                                                    | INIT-07d      | COMPLETED                                                               |

### Evidence

INIT-01

- Branch `main`, HEAD `6918110` (merge of PR #106). 12 open PRs (#13–#15, #55, #65, #98, #100, #102, #103, #107, #109, #110); none touched.
- Branch protection on `main`: required check `ci` (strict), 1 approving review, admins enforced. Ruleset `main` (id 24207418, active): required checks `ci` + `supply-chain-security` (strict), no deletion, no non-fast-forward, review threads must be resolved, stale approvals dismissed.
- Release controls: repository variables list is empty (`total_count: 0`), so `RELEASE_HOLD`, `RELEASE_PUBLICATION_ENABLED` and `STAGING_CD_ENABLED` are unset and the `release-authorization` job in `supply-chain.yml` fails closed. Publication and staging CD are held.
- Prior instructions found: root `AGENTS.md` (skills table, find-skills steps, graphify rules) and `CLAUDE.md` (imports AGENTS.md, graphify rules). Both untracked. All prior content kept in the new AGENTS.md.

INIT-02

- `orchestrator_capabilities`: `codex` offers `gpt-6-astra` and `gpt-6.2-sol` with `reasoningEffort` up to `ultra`; `claudeAgent` offers `claude-opus-5-5` with `effort` up to `ultrathink`. `canRunCrossProviderChildTask: true` for both.
- `claudeAgent_claude_code` instance: not authenticated, cannot run child tasks. Not used.
- No substitution needed.

INIT-03

- `graphify 0.9.129`. `graphify update .` rebuilt the graph: 10,290 nodes, 26,853 edges, 406 communities. `graphify query` returned results for a timeline/export question. Git hooks not installed (needs Owner approval).

INIT-04

- Skill from `GoogleChrome/modern-web-guidance` at commit `583b65a7…`. SKILL.md defaults to `npx -y modern-web-guidance@latest`; policy pins `@1.0.4`. `npx -y modern-web-guidance@1.0.4 search "accessible modal dialog" --skill-version 2026_12_03-43a3eefc` returned 10 results.

INIT-05

- Skill from `vercel-labs/skills` at commit `2e23a462…`; present in `~/.agents/skills` and symlinked into `~/.claude/skills`.

INIT-06

- Files: `AGENTS.md` (rewritten, prior content preserved), `docs/process/orchestration/{README,skill-registry,task-contract,task-ledger}.md` (new). Uncommitted; not pushed.

INIT-07a (codex / gpt-6-astra / `reasoningEffort: high`, echoed by `delegate_task`)

- Read AGENTS.md and quoted its routing row. Runtime lists graphify, find-skills and modern-web-guidance from `~/.agents/skills/`.
- `graphify --version` → 0.9.129. `graphify query` on timeline validation → 636 nodes, top files include `packages/domain/src/modules/editing/timeline.ts` and `apps/api/src/application/timeline-exports.ts`. `graphify affected "Timeline"` → 163 nodes across 75 files.
- Info: `graphify-out/.graphify_python` is absent. The CLI works without it; no action.

INIT-07b (codex / gpt-6.2-sol / `reasoningEffort: high`, echoed by `delegate_task`)

- Read AGENTS.md, quoted its routing row and the section 6 prohibitions. Runtime lists all three skills.
- `npx -y modern-web-guidance@1.0.4 search "timeline scrubber keyboard slider" …` and `retrieve "slider"` both exited 0.
- `graphify def MediaUpload` → not found (exit 4); fallback `graphify query` found `MediaWorkspace` in `apps/web/src/presentation/media-upload.tsx`. `graphify outline` / `importers` identified `manual-editor.tsx`, its test, and the editor route.
- `git status` unchanged before and after.

INIT-07c (claudeAgent / claude-opus-5-5 / `effort: high`, echoed by `delegate_task`) — verdict PASS_WITH_FINDINGS, no Critical or High

- Verified: all repo paths, gate job names and commands, release-authorization logic, architecture boundaries, every skill sha256, lock-file commits, graph stats, git hooks state; prior AGENTS.md content preserved word for word except one dropped sentence. GitHub-side claims marked NOT_VERIFIED (out of scope).

| Finding    | Sev    | Summary                                                          | Resolution                                                                                                                                  |
| ---------- | ------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| QA-INIT-1  | Medium | Ledger missing                                                   | Timing: QA ran while the ledger was being written. File now exists.                                                                         |
| QA-INIT-2  | Medium | Graph rules assume a committed graph; worktrees have none        | AGENTS.md and CLAUDE.md now say graphify-out/ is local-only and worktree agents run `graphify update .` first; contract template repeats it |
| QA-INIT-3  | Low    | `ci` description incomplete                                      | Section 5 lists the main steps, points to ci.yml for the full list, and says `pnpm check` is not parity                                     |
| QA-INIT-4  | Low    | Release-hold conditions incomplete                               | Section 6 adds push-to-main, case-exact compare, staging environment and secrets                                                            |
| QA-INIT-5  | Low    | "user" vs "Owner" for skill-install approval                     | Now "Owner"; relayed agent messages are not approval                                                                                        |
| QA-INIT-6  | Low    | Dropped "check whether a skill fits / use only on trigger"       | Restored in section 3                                                                                                                       |
| QA-INIT-7  | Low    | Delegates can't observe effort                                   | Orchestrator records effort from sent and echoed `target.options`; delegates say "configured, not self-observable"                          |
| QA-INIT-8  | Info   | graphify copy differences understated                            | Registry corrected                                                                                                                          |
| QA-INIT-9  | Info   | Dated snapshots in AGENTS.md                                     | Moved to registry and ledger                                                                                                                |
| QA-INIT-10 | Info   | Advisor vs Owner escalation order                                | Step 8: Advisor after round 1, Owner after round 2                                                                                          |
| QA-INIT-11 | Info   | QA template lacks skills/Graphify fields; QA write scope unclear | Fields added; section 5 defines QA write scope                                                                                              |
| QA-INIT-12 | Info   | Pin lives only in AGENTS.md                                      | Pinned commands (incl. `legacy-scan`) added to AGENTS.md and the contract template                                                          |
| QA-INIT-13 | Info   | Hook files untracked with hardcoded path                         | Registry records them as local-only                                                                                                         |

Authority for these edits: the Owner's initialization request for this cycle explicitly asked the orchestrator to create and update AGENTS.md and the orchestration records. They went to a fresh QA thread (INIT-07d) for re-check.

INIT-07d (claudeAgent / claude-opus-5-5 / `effort: high`, echoed by `delegate_task`; separate thread from INIT-07c) — verdict PASS_WITH_FINDINGS, no Critical or High

- All 13 QA-INIT findings confirmed resolved with file:line evidence. ci.yml steps, release-authorization conditions, `pnpm check`, hook files, links, skill hashes and lock commits re-verified. GitHub state, npx flags and repo build gates NOT_VERIFIED (out of scope).

| Finding    | Sev    | Summary                                                                                                                     | Resolution (orchestrator, round 2)                                                                                                                                                                                                    |
| ---------- | ------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QA-INIT-R1 | Medium | `graphify-out/` ignore exists only in the Owner's uncommitted `.gitignore`; worktrees from `main` could commit ~14 MB graph | AGENTS.md §4, CLAUDE.md and the contract template now say the ignore is not on `main`, forbid committing graphify-out/, require explicit staging, and tell QA to flag it. Owner decision still needed (land the `.gitignore` change). |
| QA-INIT-R2 | Low    | Contract required `legacy-scan` though the skill reserves it for broad scans                                                | Annotated as broad-modernization-only                                                                                                                                                                                                 |
| QA-INIT-R3 | Low    | Step 8 authorized the orchestrator's own policy edits                                                                       | Authority recorded as the Owner's initialization request; step 8 now limits orchestrator self-fixes to section 8 records and says AGENTS.md/CLAUDE.md change only on an Owner request                                                 |
| QA-INIT-R4 | Info   | DAG omitted INIT-07d; "full step set" wording                                                                               | DAG and wording fixed                                                                                                                                                                                                                 |
| QA-INIT-R5 | Info   | Contract template lacked the graphify-first line                                                                            | Added                                                                                                                                                                                                                                 |
| QA-INIT-R6 | Info   | Missing `prevent_self_review`; stray blank line                                                                             | Both fixed                                                                                                                                                                                                                            |

Round-2 fixes are wording-only and were not sent for a third QA round (bounded remediation). They are listed for Owner review with the rest of the uncommitted policy.

---

## Cycle UI — Complete product UI/UX (Figma + apps/web), started 2026-12-10

Objective: complete, cohesive, presentation-ready product UI from entry to export, designed as editable Figma and implemented in `apps/web`; planned features behind isolated demo adapters; independent QA. Owner mission brief received 2026-12-10. No merge or deploy authorized.

Working outputs (git-ignored): `.local/ui-program/` in the main checkout. Committed records will live on the UI branch under `docs/ui/`.

DAG (initial): UI-00 (Figma capability) ∥ UI-01 (discovery) → UI-02 (Figma foundations and component library) → UI-03.. (screen design batches, editor first) → UI-I.. (implementation batches in a worktree, each after its design batch) → UI-Q.. (QA per batch) → UI-99 (delivery).

| ID      | Task                                                                                                                                                           | Agent (provider / model / effort)                                                                                                                                                                                                                           | Depends on                        | State                                                                                     |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- |
| UI-00   | Figma MCP discovery, create design file                                                                                                                        | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | —                                 | BLOCKED — Figma plan                                                                      |
| UI-01   | Product discovery, UI inventory, IA, journeys, demo-mode boundary                                                                                              | codex / gpt-6-astra / high                                                                                                                                                                                                                                  | —                                 | COMPLETED                                                                                 |
| UI-B0   | Scope and truth-boundary decisions D1–D10                                                                                                                      | Orchestrator                                                                                                                                                                                                                                                | UI-01                             | COMPLETED (Owner may override)                                                            |
| UI-B2   | Live/demo capability ports, `/demo` route group behind `EDITAGENT_DEMO_MODE`, route skeleton, safeReturnTo grammar, docs/ui                                    | first run codex / gpt-6.2-sol / high failed on the Codex usage limit with no changes; re-run claudeAgent / claude-opus-5-5 / high (Owner-authorized substitute), worktree, branch `ui/b2-architecture`                                                      | UI-B0                             | IMPLEMENTED                                                                               |
| UI-00b  | Owner-authorized empirical draft write test (≤2 reads)                                                                                                         | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | UI-00                             | COMPLETED — CAN_WRITE_LIMITED                                                             |
| UI-02   | Figma foundations (variables, styles) and component library                                                                                                    | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | UI-00b                            | CANCELLED — stopped by Codex usage limit; continued as UI-02b                             |
| UI-02b  | Resume UI-02: finish component library from saved ledger                                                                                                       | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | UI-02                             | IMPLEMENTED — design QA folded into UI-Q1 (Figma-to-code)                                 |
| UI-03   | Figma: editor workspace screens (D) + integrated AI panel (E), states, RTL, light, responsive, prototype                                                       | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | UI-02b                            | IMPLEMENTED — QA via Figma-to-code (UI-Q3)                                                |
| UI-04   | Figma: Public & Auth (A), Workspace & Projects (B), Settings (I); library fixes (clip icon spacing, compact demo banner)                                       | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | UI-03                             | IMPLEMENTED — QA via Figma-to-code (UI-Q4)                                                |
| UI-B1   | Code design system: tokens, fonts, themes, primitives, `/demo/design-system` gallery                                                                           | codex / gpt-6.2-sol / high, worktree, branch `ui/b1-design-system` from `feat/ui-product-experience`                                                                                                                                                        | UI-02b, UI-B2                     | VERIFIED                                                                                  |
| UI-Q1   | Independent QA of UI-B1 incl. Figma-to-code (and UI-02b library quality)                                                                                       | claudeAgent / claude-opus-5-5 / high, separate thread                                                                                                                                                                                                       | UI-B1                             | COMPLETED — FAIL                                                                          |
| UI-B1R  | Remediate QA-UIB1-1..5, 7                                                                                                                                      | claudeAgent / claude-opus-5-5 / high (Codex at usage limit; standing fallback), new thread, B1 worktree t3-4461e8b5, branch `ui/b1-design-system`                                                                                                           | UI-Q1                             | VERIFIED                                                                                  |
| UI-Q1R  | Independent re-check of UI-B1R                                                                                                                                 | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B1R                            | COMPLETED — PASS_WITH_FINDINGS                                                            |
| UI-B3   | Code: editor workspace (D) + embedded AI panel (E), live and demo                                                                                              | first run codex / gpt-6.2-sol / high stopped on the usage limit with uncommitted WIP (~600 lines, worktree t3-ebf887a7); continued by claudeAgent / claude-opus-5-5 / high in the same worktree, branch `ui/b3-editor`                                      | UI-03, UI-B1                      | VERIFIED at 378b341 (PASS_WITH_FINDINGS)                                                  |
| UI-Q3   | Independent QA of UI-B3 (+ Figma-to-code vs UI-03, µs integrity, live preservation, Playwright selectors)                                                      | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B3                             | COMPLETED — PASS_WITH_FINDINGS (2 Medium open)                                            |
| UI-B3R  | Remediate QA-UIB3-1..10, 12, 13                                                                                                                                | claudeAgent / claude-opus-5-5 / high, new thread, B3 worktree t3-ebf887a7                                                                                                                                                                                   | UI-Q3                             | IMPLEMENTED                                                                               |
| UI-Q3R  | Independent re-check of UI-B3R + orchestrator merge 378b341 (B4 into B3)                                                                                       | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B3R                            | COMPLETED — PASS_WITH_FINDINGS                                                            |
| UI-I1   | Integrate `ui/b3-editor` (378b341) into `feat/ui-product-experience` (e1d83f7); semantic merge of demo HistoryPort (B5 run archive + B3 timeline undo/redo)    | codex / gpt-6.2-sol / high, integration worktree ~/.t3/worktrees/yourEditor/integration; continued mid-merge on claudeAgent / claude-opus-5-5 / high after the Codex limit                                                                                  | UI-Q3R, UI-Q5                     | IN_PROGRESS                                                                               |
| UI-05   | Figma: Media (C), Captions (F), Effects/Audio/Assets (G), Render/Export (H), run history (E), global states (J), flows page                                    | codex / gpt-6.2-sol / high                                                                                                                                                                                                                                  | UI-04                             | IMPLEMENTED — QA via Figma-to-code (UI-Q5, UI-Q8)                                         |
| UI-B5   | Code: Media (C) + AI run history pages (E), live and demo                                                                                                      | codex / gpt-6.2-sol / high, worktree t3-1e3ef66c, branch `ui/b5-media` from `feat/ui-product-experience` (f771a16)                                                                                                                                          | UI-05, UI-B1                      | VERIFIED (PASS_WITH_FINDINGS; fixes in UI-B5R)                                            |
| UI-Q5   | Independent QA of UI-B5 (+ Figma-to-code vs UI-05, upload security, B4 merge e1d83f7, walking-skeleton assertion change)                                       | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B5                             | COMPLETED — PASS_WITH_FINDINGS                                                            |
| UI-B5R  | Remediate QA-UIB5-1, 3, 4, 5 + Infos (bidi -2/-11 deferred to the shared helper after UI-A1)                                                                   | codex / gpt-6.2-sol / high, original B5 thread and worktree t3-1e3ef66c; continued on claudeAgent / claude-opus-5-5 / high after the Codex limit (standing fallback)                                                                                        | UI-Q5                             | IN_PROGRESS                                                                               |
| UI-B8   | Code: Render/Export (H) as self-contained components + renders route; editor wiring by orchestrator after B3 verified                                          | codex / gpt-6.2-sol / high, worktree t3-adc46152, branch `ui/b8-export` from `feat/ui-product-experience` (f771a16)                                                                                                                                         | UI-05, UI-B1                      | VERIFIED at 724b321 (PASS_WITH_FINDINGS); Low findings → UI-B8R                           |
| UI-Q8   | Independent QA of UI-B8 (+ Figma-to-code vs UI-05, export truth boundary, signed URLs, B4 merge 724b321)                                                       | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B8                             | PASS_WITH_FINDINGS                                                                        |
| UI-B8R  | Remediate QA-UIB8-1 (codec claim for silent renders), QA-UIB8-2 (demo invalid `?job=` returns 200), QA-UIB8-4/-5/-6/-7 where in scope                          | codex / gpt-6.2-sol / high, B8 thread/worktree (Codex limited; scheduled for reset)                                                                                                                                                                         | UI-Q8                             | PENDING                                                                                   |
| UI-B7   | Code: Captions (F), Effects/Audio/Assets (G) editor panels                                                                                                     | codex / gpt-6.2-sol / high, worktree, branch `ui/b7-panels` from `ui/b3-editor` 378b341                                                                                                                                                                     | UI-05, UI-B3R                     | IN_QA                                                                                     |
| UI-Q7   | Independent QA of UI-B7 (+ Figma-to-code vs UI-05 F/G, live caption integrity, edit-guard hooks, sidecar export)                                               | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B7                             | IN_PROGRESS                                                                               |
| UI-B9a  | Code: global states (J), command palette, shortcuts help, notifications, job tray, demo reset + backlog QA-UIB1R-1/4, QA-UIB2R-2/3                             | codex / gpt-6.2-sol / high, worktree, branch `ui/b9a-global-states` from `feat/ui-product-experience` (e1d83f7), worktree t3-4d77d178                                                                                                                       | UI-05, UI-B5                      | BLOCKED — Codex limit (reset 13:56 UTC); uncommitted WIP kept; resume scheduled 14:00 UTC |
| UI-B9b  | Final integration: merge B3/B7/B8 + fixes, editor↔export wiring, shared bidi helper (after UI-A1), author correction before push, full QA                      | TBD                                                                                                                                                                                                                                                         | all batches                       | PENDING                                                                                   |
| UI-B4   | Code: public/auth (A), workspace/projects (B), settings (I), app shell, live and demo                                                                          | first run codex / gpt-6.2-sol / high stopped on the Codex usage limit with no changes (idle worktree t3-46f77f34 holds `ui/b4-workspace`); re-run claudeAgent / claude-opus-5-5 / high under the standing fallback, worktree, branch `ui/b4-workspace-opus` | UI-04, UI-B1                      | VERIFIED at 1a05fd9 (integrated); B4R round 1 FAIL → Advisor before round 2               |
| UI-Q4   | Independent QA of UI-B4 (+ Figma-to-code vs UI-04, security of auth/return-to/boot script)                                                                     | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B4                             | COMPLETED — PASS_WITH_FINDINGS                                                            |
| UI-B4R  | Remediate QA-UIB4-1..5, 7                                                                                                                                      | claudeAgent / claude-opus-5-5 / high, new thread, B4 worktree t3-4bbff36c                                                                                                                                                                                   | UI-Q4                             | IMPLEMENTED                                                                               |
| UI-Q4R  | Independent re-check of UI-B4R                                                                                                                                 | claudeAgent / claude-opus-5-5 / high, new thread                                                                                                                                                                                                            | UI-B4R                            | COMPLETED — FAIL                                                                          |
| UI-A1   | Technical Advisor: round-2 approach for QA-UIB4-3 (Arabic first paint) and QA-UIB4-2 (bidi bypass)                                                             | codex / gpt-6.2-astra / high (+ Advisor Scout codex / gpt-6-luna / high ×3: UI-A1-S1..S3)                                                                                                                                                                   | UI-Q4R                            | COMPLETED                                                                                 |
| UI-B4R2 | Round 2: roll back the body gate (Advisor option c; QA-UIB4-3 stays open pending Owner decision on locale rendering) + shared bidi display helper (QA-UIB4R-2) | claudeAgent / claude-opus-5-5 / high, B4R implementer thread, worktree t3-4bbff36c                                                                                                                                                                          | UI-A1                             | IN_PROGRESS                                                                               |
| UI-SK   | Install webapp-testing and accessibility skills                                                                                                                | Orchestrator                                                                                                                                                                                                                                                | Owner approval (given 2026-12-10) | COMPLETED                                                                                 |

UI-00 evidence: 56 Figma MCP tools available in the Codex session (`mcp__codex_apps__figma_*`, including `use_figma`, `create_new_file`, `get_design_context`, `get_screenshot`). `whoami` returned one plan: a Starter team, seat `View`. No file created. Figma docs, independently re-read by the orchestrator: canvas writes need a Professional, Education, Organization or Enterprise plan with edit access (Full seat; a Dev seat can write in drafts). View/Collab seats get 20 read calls per month; Full/Dev on Professional or Education get 200 per day, 10 per minute. Canvas writes are free during the beta. Report: `.local/ui-program/figma/ui-00-report.md`.

UI-SK evidence: `webapp-testing` at anthropics/skills `c82f95bc…` and `accessibility` at addyosmani/web-quality-skills `afa8da94…`, both matching the reviewed commits. Visual-regression candidates rejected (all under 800 installs, unknown authors).

UI-00b evidence: Owner chose "try a draft anyway". Draft Figma file created in personal drafts. One `use_figma` call wrote pages, Auto Layout, a bound colour variable, a 2-variant component set and a click prototype interaction. Fourth page rejected: "The Starter plan only comes with 3 pages." 1 rate-limited read used (`get_screenshot`). Report `.local/ui-program/figma/ui-00b-report.md`.

Decisions (orchestrator, 2026-12-10):

- Figma structure adapted to the 3-page cap: `01 Design System`, `02 Screens` (one Section per product area), `03 Flows & Prototype`.
- Rate-limited Figma reads (≈19 left this month) are reserved for reference exports; agents verify with `use_figma` in-script reads and inline screenshots.
- Brand base kept from `apps/web/src/app/globals.css` (ink/amber, dark-first). Fonts move from unloaded "Avenir Next" to Inter + IBM Plex Sans Arabic for Arabic support.
- Recommended to the Owner: the free Figma Education plan would lift both limits.

UI-01 evidence: `.local/ui-program/discovery/ui-01-discovery.md` (523 lines). 114 screen/panel/state units: 46 implemented, 29 partial, 11 planned, 18 backend-blocked, 10 outside approved scope. Key fact: production AI planning stops with `PLANNER_NOT_CONFIGURED`; the public agent-run endpoint takes no prompt. 18 engineering risks (R1–R18) and 14 source conflicts (C1–C14) recorded.

UI-B0: decisions in `.local/ui-program/decisions.md` (copied to `docs/ui/decisions.md` by UI-B2). Summary: full scope incl. Owner-named landing/onboarding/recovery/appearance; demo workspace under `/demo`, off by default; no architecture-rule change for preview; live captions stay source-bound; no backend work; sanitized agent summaries only; keep URLs and ink/amber identity.

Batch plan (from UI-01 §8, adopted): B1 design system (Figma UI-02 → code tokens and primitives) → B2 architecture (running) → B3 editor (priority) ∥ B4 auth/dashboard/projects → B5 media → B6 AI editing → B7 captions/effects/assets → B8 render/export → B9 integrated polish and final QA. Each code batch follows its Figma design batch and gets independent QA.

2026-12-10 ~14:57 UTC: the Codex account hit its usage limit ("try again at 4:37 PM"). UI-B2 had made no changes. UI-02 stopped partway; its `design-system-ledger.json` and `tokens.json` survive. Figma facts from UI-02: the plan rejected a second variable mode, so a `Semantic Light` collection was created instead; IBM Plex Sans Arabic is unavailable on canvas, so D10 now uses Noto Sans Arabic in Figma and code.
Owner decision (same time): authorize `claude-opus-5-5` (high) as a temporary Implementer for repo code. Figma work stays on Codex, because only Codex has the Figma plugin. QA stays independent in separate Opus threads, never the implementing thread. Scheduled task `693ccf4e…` resumes UI-02 at 16:45 UTC.

UI-B2 implementer report (unverified until UI-Q2): commits `cf4f1bc`, `5374134`, `40bb9f8` on `t3/b2-live-demo-architecture` (the failed Codex run's idle worktree holds `ui/b2-architecture`). 92 files under `apps/web` and `docs/ui`. Claims: web typecheck, test (165/165; 130 existing + 35 new), build, lint, architecture and check:api-client pass; demo routes 404 unless `EDITAGENT_DEMO_MODE` is exactly `enabled`. Declared risk: the Next.js build reported that 16.4.1 is affected by a known security vulnerability (not upgraded; Owner decision). Graph 10,194 → 10,742 nodes in the worktree.

UI-Q2 evidence (report `.local/ui-program/qa/ui-q2/report.md`, 30 screenshots): PASS_WITH_FINDINGS, no criterion unmet. Ran: web typecheck, test (165/165; 130 base + 35 new verified), build (first run hit Next `SecurityFatalError`, retry passed), architecture, root typecheck, check:api-client (no diff). `pnpm lint` fails only on local graphify-out/ files. Root `pnpm test` fails only on DB-backed API/media-worker suites (no Postgres here: ECONNREFUSED 5432), which needs CI or a service run before merge. Isolation proven against `next start`: demo 404 for every flag value except exact `enabled`; demo IDs never reached a logging fake upstream; fixtures only in the demo chunk; 66 adversarial return targets rejected; axe clean at 1440/390.
Findings: QA-UIB2-1 Medium, pre-existing: next@16.4.1 has 7 moderate advisories, fixed in ≥16.4.5. Dependabot PR #110 bumps to 16.4.6 but its CI is red (ci, walking-skeleton, supply-chain-security and several images fail). Owner decision; not part of the UI batch. QA-UIB2-2 Low: accepted, documented as a limitation. QA-UIB2-3..5 Low and 6..9 Info: sent to UI-B2R. Branch-name exception recorded.

UI-B2R implementer report: commits `2e7fe46`, `a92ebfa`, `4acdaf0`. Local `feat/ui-product-experience` = `4acdaf06201ca3bffd7f3488b1b5c61e3581c993` (not pushed). Claims: web tests 182/182, typecheck, build (passed on retry after Next SecurityFatalError), architecture, prettier and eslint pass. Screenshots preserved in `.local/ui-program/evidence/ui-b2r/`.

UI-Q2R evidence (`.local/ui-program/qa/ui-q2r/report.md`, 20 screenshots): QA-UIB2-2..9 resolved; no regressions. Web tests 182/182, typecheck, eslint, prettier and architecture pass; demo-flag matrix (8×36) and demo-ID leak check (84 requests, 0 leaks) re-run against `next start`; axe 0 violations. New Info findings go to the backlog: QA-UIB2R-1 (demo cannot script `unauthenticated`; for B6), QA-UIB2R-2 (invalid-ID 404 text is client-rendered; for B9), QA-UIB2R-3 (deployment scan misses indirect flag injection; for B9).
QA-UIB2-2 (demo chunk shipped in production builds) accepted by the orchestrator under decision D3 as a documented limitation; the Owner may reverse it.
QA-UIB2-1 (next@16.4.1 advisories, Medium, pre-existing) remains an open Owner decision.
Merge readiness: `ci` and `supply-chain-security` have not run on `4acdaf0` (nothing pushed); root DB-backed tests need services.

2026-12-10: Owner policy change. Technical Advisor model changed from `gpt-6-astra` to `gpt-6.2-astra` (codex, high). New role Advisor Scout (`codex` / `gpt-6-luna`, the small model, high effort per policy) does all fact-finding for the Advisor, so the Advisor does not explore the codebase itself. AGENTS.md §1 and §2 and the task-contract template updated. Past tasks UI-01 and INIT-07a ran on `gpt-6-astra` under the earlier policy.

UI-02 partial state at 16:45 UTC (from `design-system-ledger.json`): 3 pages; collections Primitives, Semantic and Semantic Light (second mode rejected: "Limited to 1 modes only"); 29 text and effect styles (Latin + Arabic); foundations docs frames done; component sets so far are Icons ×3, Button Primary/Secondary/Ghost/Danger and IconButton. UI-02b started 16:45 UTC to finish the rest.

UI-02b evidence: 48 component sets, 484 variants; 146 icon instances checked; 34 contrast pairs checked in both themes; tokens.json has 74 semantic tokens and uses Noto Sans Arabic. Report `.local/ui-program/figma/ui-02-report.md`, PNGs `ui-02-components-*.png`. Orchestrator visual spot-check: consistent, professional; tight icon/label spacing in TimelineClip to be checked in Figma-to-code QA.
Owner decision (2026-12-10 ~17:xx UTC): Codex is the default for code; on a Codex usage limit, code tasks switch to Opus without asking (recorded in AGENTS.md §1). UI-03 (Figma) and UI-B1 (code) run in parallel on Codex.

UI-03 evidence: 35 editable frames (live, demo, recovery, AR-RTL, light, responsive), 74 native prototype interactions, 50 canvas checks passed. Report `.local/ui-program/figma/ui-03-report.md`, ledger `ui-03-screens-ledger.json`, PNGs `ui-03-editor-default.png` and `ui-03-ai-plan.png`. Figma AI credits were used for one synthetic preview still (Cairo). Orchestrator spot-check: credible pro-editor layout, demo banner and illustrative-preview label present; clip icon/label collision and a tall demo banner sent to UI-04 as library fixes.

UI-B1 implementer report (unverified until UI-Q1): commit `37744c18ee276074433f1305d806f889a91ae44b` on `ui/b1-design-system`. Claims: web tests 197/197 (182 + 15 new), typecheck, architecture, prettier, eslint pass; build passed on retry after the Next `SecurityFatalError`; axe 0 violations; lowest contrast 4.59:1 text, 3.33:1 UI. 2 Figma reads used. Screenshots `.local/ui-program/evidence/ui-b1/`.
Observation (orchestrator): every UI-B2 and UI-B1 commit is authored and committed as the machine-default identity `Ubuntu <machine-user@cloud-host>`, not an Owner identity. Not pushed. Setting a repo-local author and any rewrite of these local commits need Owner approval; raised with the Owner, no change made.

UI-04 evidence: 69 editable screens on page 02 Screens (20 public/auth at node 38:17141, 42 workspace/projects at 40:18180, 7 settings/account at 41:22160), 1024/390 frames for dashboard, project details and sign-in, AR-RTL sign-in and dashboard, light dashboard. Library fixes: icon spacing in 41 timeline/track-header variants, compact demo banner on 26 editor instances. 273 prototype interactions verified. Report `.local/ui-program/figma/ui-04-report.md`, ledger `ui-04-screens-ledger.json`, PNGs `ui-04-dashboard.png`, `ui-04-project-details.png`.
2026-12-10: UI-Q1 (Opus QA of B1) and UI-B3 (Codex editor) dispatched in parallel; after UI-04, UI-05 (Figma) and UI-B4 (Codex, file scope disjoint from B3) dispatched. B3/B4 branch from the B1 tip; B1 QA fixes will be merged into them.
Orchestrator spot-check of `ui-04-dashboard.png`: consistent with the library and the ink/amber identity. Items for Figma-to-code QA (UI-Q4): "Recent projects" repeats the first row of "All projects"; nav items Assets/Fonts/Components/BrandKits need live-vs-demo availability labels that match the code.
2026-12-10: Codex usage limit hit again ("try again at 9:45 PM"). UI-B4 switched to Opus under the standing authorization (AGENTS.md §1); branch-name exception `ui/b4-workspace-opus`. UI-B3 (Codex) had uncommitted editor work in worktree t3-ebf887a7 when the limit hit; UI-05 (Figma) can only resume on Codex after the reset.
UI-05 first run stopped on the Codex usage limit before writing to the canvas (no ui-05 ledger saved). Figma work cannot fall back to Opus. One-off resume scheduled for 2026-12-10 21:52 UTC.
UI-B3 Codex run stopped on the usage limit with uncommitted WIP (manual-editor.tsx refactor, new presentation/editor/{preview-clock,use-editor-controller,track-model,time,timeline}, a bundled cairo-source.jpeg). Continued on Opus under the standing fallback in the same worktree; the contract requires a critical review of the WIP and the image's provenance.

UI-Q1 evidence (`.local/ui-program/qa/ui-q1/report.md`, screenshots incl. `regression/` base-vs-B1 diffs, `gallery-audit.json`, `keyboard-audit.json`): FAIL. Passed: 74/74 semantic tokens and 24 type styles match tokens.json in both themes; legacy aliases resolve; zero third-party font requests; axe 0 violations ×8; 398-stop focus walk; targets ≥24px; keyboard for tabs/segmented/menu/context menu/dialog; demo 404 matrix; no unsafe HTML; no dependency changes. Checks: typecheck, test 197/197, architecture, eslint, prettier pass; build passed on retry (QA-UIB2-1 carry-over); check:api-client no diff after building apps/api. Not verified: data-backed dashboard/project/editor pages, some Figma frames not in the exported PNGs, Firefox/WebKit, screen reader.
Findings: QA-UIB1-1 Medium (`--space-*` tokens collide with Tailwind v4 `space-*` utilities: space-y-4 = 4px; sign-in/up regression); QA-UIB1-2 Medium (`:dir(rtl)` rewritten to `:lang()` by the build; LTR scrub slider in Arabic UI fills from the wrong end; tooltip RTL offset); QA-UIB1-3 Low (hover tooltip swallows Escape for an open menu); QA-UIB1-4 Low (no Arabic face in the default sans stack); QA-UIB1-5 Low (undocumented Figma deviations: Queued/Cancelled badge fill, badge icon 12 vs ~20px, medium icon button 36×36 vs ≥40×36, gallery toasts without dismiss); QA-UIB1-6 Low (commit author identity — Owner decision); QA-UIB1-7 Info (shadow double transparency; orchestrator decision: match tokens.json). Remediation round 1 → UI-B1R. B3 and B4 implementers told not to work around QA-UIB1-1/2; the orchestrator merges the fix into their branches.
2026-12-10 ~22:00–22:50 UTC: the Claude 5-hour limit stopped UI-B1R, UI-B3 (Opus) and UI-B4 (Opus) mid-run (reset 22:50 UTC). State at 22:50: B1R uncommitted edits in t3-4461e8b5; B3 commits `43ba0be` (checkpoint of the Codex WIP) and `4122998` plus uncommitted edits in t3-ebf887a7; B4 commits `3b0e391`, `6c02efc` on `ui/b4-workspace-opus` (worktree t3-4bbff36c) plus 4 untracked tests. All three resumed in their own threads (context kept) at 22:50 UTC on claude-opus-5-5 / high. UI-05 retry dispatched on codex / gpt-6.2-sol / high (Figma cannot fall back). Scheduled task `af97e228…` fired and was handled.
UI-B1R implementer report (unverified until UI-Q1R): commits `da3d982`, `f771a16` on `ui/b1-design-system` (15 files, +444/−135). Claims: `--space-*` removed in favour of `--spacing-ui-*`, space-y utilities byte-identical to base; no `:dir()` in built CSS (also replaced three `rtl:` variants), inherited `--ui-inline-direction`; hover tooltip no longer swallows Escape; sans stack Inter → Noto Sans Arabic → Inter fallback; badges/icon buttons/toasts aligned with Figma; shadows match tokens.json. Web tests 205/205, typecheck, architecture, eslint, prettier pass; build passed on retry; axe 0 ×8. The first token test imported `tailwindcss` and failed `pnpm architecture`; replaced with a source-level guard (gate untouched). The VM rebooted during the run (/tmp wiped). Evidence `.local/ui-program/evidence/ui-b1r/`.
UI-B4 implementer report (unverified until UI-Q4): commits `3b0e391`, `6c02efc`, `eafa0c7`, `6317f43` on `ui/b4-workspace-opus` (46 files, +5291/−430, apps/web and docs/ui only). Claims: all 8 criteria met; web tests 245/245, typecheck, build (retry), architecture (after building other packages), prettier, eslint, check:api-client pass; axe 0 across 39 page states. Deviations listed in docs/ui/workspace.md. Evidence `.local/ui-program/evidence/ui-b4/` (39 screenshots).
Orchestrator integration: merged `ui/b1-design-system` (f771a16) into `ui/b4-workspace-opus` → `1a05fd9`; conflicts in apps/web/package.json (test list union) and layout.tsx (boot script + composeSansStack) resolved by the orchestrator; web typecheck exit 0, web tests 253/253. Noted for QA: B4 adds `rtl:` Tailwind variants (QA-UIB1-2 defect class) and a `dangerouslySetInnerHTML` preferences boot script in layout.tsx.
UI-B3 implementer report (unverified until UI-Q3): commits `43ba0be` (Codex WIP checkpoint), `4122998`, `9bb3d8f`, `1b9b40a`, `8f80774`, `d81096f` on `ui/b3-editor` (38 files, apps/web and docs/ui). Claims: criteria 1–6, 8, 9 met; 7 (performance) implemented, not measured; web tests 214/214 (17 new); typecheck, build (retry), architecture and check:api-client (after building other packages), prettier, eslint pass; axe 0. Playwright specs not run. Fixed during self-check: frame-step rounding, viewport overflow under the demo banner, right-panel overflow, load-error copy, hard-coded live AI reason. Codex WIP partly kept (time.ts, preview-clock.ts), rest rewritten. `cairo-source.jpeg` (synthetic Figma still, 172,960 bytes) removed in `9bb3d8f` but remains in history via `43ba0be`: a squash merge drops it; otherwise removal needs an Owner-authorized history rewrite. Evidence `.local/ui-program/evidence/ui-b3/` (20 screenshots, axe-report.json).
Orchestrator integration: merged `ui/b1-design-system` (f771a16) into `ui/b3-editor` → `b4beefd`; package.json test-list conflict resolved (union); web typecheck exit 0, tests 222/222; no `rtl:`/`:dir()`/`--space-*` usage in B3 code.
UI-Q1R evidence (`.local/ui-program/qa/ui-q1r/report.md`): PASS_WITH_FINDINGS. All in-scope UI-Q1 findings fixed and confirmed in compiled CSS and the browser: 436/439 shared Tailwind rules identical to base (3 intended `rounded-*`), probe detects 48 diffs on original B1; no `:dir(` in build; slider/tooltip/mirroring correct in 8 nested dir/lang contexts; Escape order correct; Noto Sans Arabic fallback with no extra loads on Latin pages; badges/icon buttons/toasts match; shadow alphas match tokens.json; axe 0 ×8; 11 mutations each fail the token guard. Checks: typecheck, test 205/205, build (retry), architecture, eslint, prettier, check:api-client pass. Findings to the B9 backlog: QA-UIB1R-1 Low (design-system.md:10 overstates what the token test checks), QA-UIB1R-2..4 Info (Noto fallback for non-Latin symbols, `dir="auto"` follows parent, gallery toast dismiss focus). QA process note: the QA thread stopped its servers with `pkill -f next-server`, which could hit concurrent QA servers; parallel QA threads warned.
UI-B1 VERIFIED. Integration: `feat/ui-product-experience` fast-forwarded 4acdaf0 → f771a16 (local only, not pushed). B3 (`b4beefd`) and B4 (`1a05fd9`) already contain f771a16.
UI-05 evidence: 95 editable screens on 02 Screens (C Media 57:22725, F, G, H, E, J sections) and 41 frames on 03 Flows & Prototype; journey index 61:2306, academic demo start 61:2372, live walkthrough start 61:9757; 85 journey + 197 screen interactions verified; 0 library master changes; contrast table in both themes; 2 get_screenshot + 2 get_interaction_context reads (rate-limited reads now exhausted for the month). Report `.local/ui-program/figma/ui-05-report.md`, ledger `ui-05-screens-ledger.json`, PNGs `ui-05-media-library.png`, `ui-05-export-progress.png`. All Figma screen batches (A–J, responsive, flows) are now designed.
UI-B5 and UI-B8 dispatched in parallel on Codex with disjoint file scopes (B5: media + runs; B8: presentation/export/**, job-progress.tsx, renders routes). Both forbid `rtl:`/`:dir()` and broad pkill.
UI-Q4 evidence (`.local/ui-program/qa/ui-q4/report.md`): PASS_WITH_FINDINGS, no Critical/High/Medium. Checks on 1a05fd9: typecheck, test 253/253, eslint, prettier, architecture (5 kept, 0 broken), check:api-client pass; web build passed on retry. Not run: root `pnpm test`, full `ci`, Playwright e2e (need Postgres/Redis/SeaweedFS). Security: auth/BFF/session/return-target code unchanged; BFF still returns 403 for viewer/editor rename/delete; 19 hostile returnTo payloads contained; boot script constant-only and robust to hostile localStorage; no existence oracle; demo flag matrix and no demo ID reached the fake upstream. axe 0 across 200 runs. Findings: QA-UIB4-1 Low (session-ended notice shown without a prior session), QA-UIB4-2 Low (no bidi isolation for project names/units in Arabic UI), QA-UIB4-3 Low (pre-hydration English text in RTL with lang="ar"), QA-UIB4-4 Info (latent `rtl:` selector risk), QA-UIB4-5 Info (two undocumented Figma deviations), QA-UIB4-6 Info (no CSP; boot-script hash needed if added), QA-UIB4-7 Info (focus to body when drawer auto-closes on resize). All except -6 sent to UI-B4R.
Integration: `feat/ui-product-experience` fast-forwarded f771a16 → 1a05fd9 (B4 verified; local only).
UI-Q3 evidence (`.local/ui-program/qa/ui-q3/report.md`, 60 screenshots): PASS_WITH_FINDINGS, no Critical/High/security findings. Live create/trim/split/captions/conflict/render verified against a logging fake API behind `next start` (exact µs strings + hash on every edit; 409 keeps the draft); live AI unavailable; demo journey 0 API requests; spec selectors (graduation-demo, caption-demo) resolve uniquely; axe 0 across 32 states; 600-clip timeline: 100 frame steps 368 ms, lanes unchanged during playback; one job stream per project. Checks: typecheck, test 222/222, eslint, prettier, check:api-client, architecture, other packages build 13/13 pass; web build on retry. Playwright e2e run BLOCKED (no Docker socket access). Findings: QA-UIB3-1 Medium (keyboard split bypasses render/caption-save busy checks: running export disappears from drawer; self-inflicted 409), QA-UIB3-2 Medium (timecode wrong at 29.97/23.976: frame field reaches 30; display only), QA-UIB3-3..13 Low/Info (hidden unavailable reasons, truncated illustrative label, mirrored transport in RTL, focus loss at 1024, time semantics, live AI link to /demo 404s in real deployments, narrow-clip trim handles, PageUp/Down drift, image in history 43ba0be, >2^53 scrubber precision, demo drawer after simulated render). Sent to UI-B3R (except -11: squash-merge note).
2026-12-10/11 night: both providers hit their limits (Claude 5-hour limit and Codex, reset 03:50 UTC). UI-B3R and UI-B4R had made no changes; both resumed in their Opus threads at 03:50 UTC. UI-B5 implementer report (unverified until QA): commits `738d3e9`, `d0992c6`, `a8ecb97`, `ea7f012` on `ui/b5-media`; claims criteria 1–8 met with stated limits (live per-file transcribing badge impossible from current events; live analyzer retry and source removal unavailable because the BFF lacks routes; server enforces 30-min limit at inspection); web tests 212/212; axe 0 across 21 states; resumable recovery verified in Chrome; Docker-backed e2e not run. Orchestrator trial merge of `feat/ui-product-experience` (B4) into `ui/b5-media` hit semantic conflicts (runs route: B4 project tab vs B5 RunPage; demo-entry links) — aborted, no changes; integration sent to the B5 implementer. Codex refused resumes at 03:51 UTC; scheduled task `86369436…` retries B5 integration and B8 at 04:05 UTC (Opus fallback if still limited).
UI-B5 integration (Codex resumed automatically after the limit): merge `e1d83f7` of `feat/ui-product-experience` (1a05fd9) into `ui/b5-media`; Runs and Media render inside B4's project tabs; demo entry keeps B4's link plus scenario Media/Runs links; walking-skeleton assertion changed to expect "Queued" while the inspection worker is stopped (QA to judge). Claims: web tests 260/260, all local checks pass, axe 0 across 24 states. Evidence `.local/ui-program/evidence/ui-b5/merged/`.
2026-12-11 04:05 UTC (scheduled task `86369436…`): UI-B5 had already resumed automatically and completed its integration merge; UI-B8 was still failed and was resumed in its Codex thread (Codex available again; no Opus switch needed).
UI-B4R implementer report (unverified until UI-Q4R): one commit per finding on `ui/b4-workspace-opus` (`f4f5aa4` -1, `fbd36d7` -4, `83ee5df` -2, `7050483` -5, `a098187` -7, `0fcf46c` -3 + CSP note -6). Approach for -3: boot script marks stored-Arabic pages pending, body `visibility:hidden` until Arabic strings render, 1.5 s failsafe to English LTR; new CSP hash recorded in workspace.md. Claims: web tests 272/272 (19 new), all local checks pass, axe 0 across 32 runs. Evidence `.local/ui-program/evidence/ui-b4r/`.
UI-B8 implementer report (unverified until QA): commits `68de589`, `e67a322` on `ui/b8-export` (22 files). Claims: criteria 1–8 met; web tests 215/215; all local checks pass (build on retry); axe 0 across 22 states; Chromium + Firefox smoke at 5 widths (WebKit cannot launch: missing host libraries); live project-wide render history honestly unavailable; download and link refresh verified against a mock upstream. Evidence `.local/ui-program/evidence/ui-b8/` (23 screenshots). Orchestrator trial merge with `feat/ui-product-experience` conflicted on the renders route (B4 project tab vs B8 page) — aborted with no changes; integration sent to the B8 implementer.
UI-B3R implementer report (unverified until UI-Q3R): commits `3bb35ed`, `e338d97`, `ac25e7b`, `c20e268`, `ef5c6b1`, `e54d518`, `79acad2`, `16a593e`, `b8d3076`, `0a2ec46` on `ui/b3-editor`. Single edit guard (`edit-guard.ts`) for all entry points; SMPTE drop-frame for 29.97/59.94 and non-drop otherwise via BigInt; scrubber by frame index; visible disabled reasons; LTR transport in RTL; demo link via server-side `isDemoModeEnabled()`; narrow-clip handles + "Clip actions" button; demo drawer shows simulated render. Claims: web tests 239/239 (17 new), all local checks pass, axe 0 across 32 states, spec selector replay unique. Incident reported by the implementer: `git stash` is shared across worktrees; its `stash pop` briefly applied another worktree's lint-staged backup (dashboard.tsx, i18n.ts, workspace.md), which it reverted in its own worktree. Orchestrator check: B4 worktree clean at `0fcf46c` with all six B4R commits; stash list empty. Contracts from now on forbid `git stash`.
Orchestrator integration: merged `feat/ui-product-experience` (1a05fd9) into `ui/b3-editor` → `378b341`; list-only conflicts (package.json test list, tsconfig.test.json, docs/ui/README.md) resolved as unions; web typecheck 0, tests 287/287, eslint 0.
UI-B8 integration: merge `724b321` of `feat/ui-product-experience` (1a05fd9) into `ui/b8-export`; Renders live/demo inside B4's project tabs, overview and direct route share the export panel, `?job=`/`?timeline=` links kept. Claims: web tests 263/263, all local checks pass, axe 0 across 24 states, 25 screenshots in `.local/ui-program/evidence/ui-b8/merged/`.
2026-12-11 morning: both providers hit their limits again (Claude 5-hour limit reset 08:50 UTC, Codex 08:51 UTC). Stopped mid-run: UI-Q3R, UI-Q4R, UI-Q5, UI-Q8 (Opus QA) and UI-B7 (Codex; was re-running its axe matrix after moving panel inspectors into the right column). Scheduled task `0d87d3d9…` resumes them at 08:56 UTC, at most 3 Opus QA threads at once (Q3R, Q4R, Q8 first; Q5 after one completes).

### Owner decisions 2026-12-11 (~08:50 UTC)

1. Git author — approved. Repo-local identity set (`git config --local`, shared by all worktrees; global/system config untouched): `YourAiEditor AI Agents <ai-agents@youraieditor.invalid>` (RFC 2606 `.invalid` domain: attributes agent work without impersonating the Owner or any real account). Verified: `git var GIT_AUTHOR_IDENT` in a worktree resolves to it. Existing commits: all commits on the UI branches since `main` (6918110) are agent-generated and unpublished (`git branch -r --contains` empty for ui/b1-design-system, t3/b2-live-demo-architecture, ui/b3-editor, ui/b4-workspace-opus, ui/b5-media, ui/b8-export, ui/b7-panels, feat/ui-product-experience); every one is authored/committed as `Ubuntu <machine-user@cloud-host>`; no human-authored commits among them. Orchestrator decision: the author correction is done once, on the final integration branch before its first push (after all batches are verified and merged), so running agents and QA are not invalidated by SHA churn. It will record old→new hashes, verify tree hashes are identical except for the intended removal below, and re-run validation on the resulting commits.
2. Squash merge — approved as the strategy; not an authorization to merge. Stray image inspected: `cairo-source.jpeg` (sha256 df779b0d…8515, 768×1376, in 43ba0be only, removed in 9bb3d8f) is an AI-generated Cairo skyline (C2PA/IPTC "Made with Google AI", trainedAlgorithmicMedia), no people, no text, no GPS/EXIF personal data, no credentials. Not sensitive; absent from the final tree. It will still be dropped from unpublished history during the step-1 rewrite (unused binary). Other binaries added on UI branches: `presentation/export/samples/{clean,captioned}.mp4` (B8; 5 s, 360×640, H.264/AAC, FFmpeg Lavf-generated, 12–14 KB) — synthetic demo samples; QA-Q8 to confirm content.
3. Docker — conditionally approved. Inspection: only the rootful daemon socket (`/var/run/docker.sock`, root:docker 660); the agent user is not in `docker` (and must not be added); no rootless tooling installed (no dockerd-rootless-setuptool.sh, rootlesskit, slirp4netns, newuidmap); subuid/subgid ranges exist; no dedicated test account. Safe local Docker is not available without host-level changes (package install via sudo, or a new account), which need explicit Owner authorization. Conclusion: Docker-dependent e2e (walking-skeleton, graduation-demo, caption-demo) run in GitHub CI; locally, agents continue with unit tests, `next start` + fake upstreams and static selector audits.
   2026-12-11 ~08:56 UTC (scheduled task `0d87d3d9…`): resumed in their own threads — UI-Q8 (resumed ~08:53 with the extra mp4-sample check), UI-Q3R, UI-Q4R (Opus QA), UI-B7 (Codex; WIP checkpoint first). UI-Q5 held back (max 3 concurrent Opus QA threads) and resumes when one of Q3R/Q4R/Q8 completes.
   UI-Q4R evidence (`.local/ui-program/qa/ui-q4r/report.md`): FAIL. Checks pass (typecheck, test 272/272, eslint, prettier, architecture, check:api-client; build on retry); 96 axe runs 0 violations. Fixed and verified: QA-UIB4-1, -4, -5, -7. Not fixed: QA-UIB4R-1 Medium (round-1 fix for -3: 1.5 s failsafe fires 5/5 under mobile throttling; Arabic LCP ~2.0–2.3 s vs ~0.5 s; English→Arabic flip; CLS up to 0.567; docs overclaim), QA-UIB4R-2 Low (FSI/PDI isolation bypassed by names containing U+2069 then U+202E; reverses app text). Info: -3 (React hydration-error lang flicker), -4 (`ui-mirror-rtl` ignores dir=auto), -5 (sign-in/up switch link returnTo only on click; pre-existing). Per AGENTS.md §2 step 8, the Technical Advisor is consulted (UI-A1) before round 2. UI-Q5 resumed (QA slot freed), with the bidi-bypass check added for filenames.
   UI-Q5 evidence (`.local/ui-program/qa/ui-q5/report.md`, 81 screenshots): PASS_WITH_FINDINGS (1 Medium, 5 Low, 5 Info). Checks: typecheck, test 260/260, eslint, prettier (85 files), other-package build, architecture (0 violations), check:api-client pass; build on retry. Upload integrity verified (core upload code unchanged; recovery only for the matching file; cancel aborts; discard DELETEs and clears IndexedDB; signed preview URLs not logged/stored). Truth boundary and demo isolation hold; B4 tabs and non-disclosing copy intact; walking-skeleton "Queued" change judged equivalent and correct (spec stops the worker first). axe 0 across 168 runs. Findings: QA-UIB5-1 Medium (600 sources → 600 signed-preview requests and ~594 inspection-status requests repeated per event; long tasks 380/583 ms), QA-UIB5-2 Low and QA-UIB5-11 Low (bidi control characters in filenames: same bypass as QA-UIB4R-2; recovery copy lacks <bdi>), QA-UIB5-3..5 Low (focus after retry, misleading rejected-file banner/stale reason, English server messages not isolated in Arabic UI), Info items (spec hover margin, demo run IDs visible, undocumented Figma deviations, inline uploader discards without confirmation, Arabic copy gaps).
   Integration: `feat/ui-product-experience` fast-forwarded 1a05fd9 → e1d83f7 (B5 verified; local only).
   UI-B7 implementer report (unverified until UI-Q7): commits `4f6d4d0`, `d588572`, `c23d4dc` on `ui/b7-panels` (worktree t3-292f7c8d, base 378b341). Claims: criteria 1–8 met; live captions read-only with style via existing API + exact hash; demo effects/audio/assets via edit guard with undo/redo; zero microphone requests; web tests 292/292; all local checks pass (build on retry); axe 0 across 96 cases. Editor-core hooks touched: edit-guard.ts (panel write intent), use-editor-controller.ts (shared command lock, cancellation, demo history adoption). Its first commit hook briefly created/removed a lint-staged backup stash; later commits disabled stash backups.
   UI-Q3R evidence (`.local/ui-program/qa/ui-q3r/report.md`): PASS_WITH_FINDINGS. All in-scope UI-Q3 findings fixed and independently verified (edit guard enumerated from code, superset of base rules, no deadlock after error/409/offline; SMPTE reference matched on every frame for 10 rates over 25 h and values to ~1e23 µs; exact µs splits above 2^53; tooltips meet 1.4.13; live server shows no demo link; demo journey 0 upstream requests). Merge 378b341 clean unions; no stray B4-file changes. axe 0 across 32 states; selector replay end to end. Checks: typecheck, test 287/287, other-package build 13/13, architecture, prettier, eslint, check:api-client pass; build on retry. New: QA-UIB3R-1 Low (three disabled controls without visible reason; editor.md:86 overstates), QA-UIB3R-2 Info (caption edits rely only on disabled buttons, not the guard's second check). Both to the B9b backlog. Skip-link item not applicable (editor is full-screen without AppShell; landmarks present).
   UI-B3 VERIFIED. Orchestrator created integration worktree ~/.t3/worktrees/yourEditor/integration (branch `feat/ui-product-experience`). Trial merge of `ui/b3-editor` hit semantic conflicts in demo history-port/adapters/workspace (B5 run archive vs B3 timeline undo/redo) — aborted with no changes; integration delegated as UI-I1.
   UI-A1 result (`.local/ui-program/advisor/ui-a1.md`): root cause — the first document response is English/LTR and localStorage is invisible to the server; no client-side gate can deliver translated HTML on first paint, and the 1.5 s gate trades it for slower LCP and worse CLS. Recommended overall fix (a): explicit locale cookie (en|ar) + prerendered EN/AR variants served at the same URLs via cookie-matched rewrites/proxy, locale-aware root layout, migration of localStorage-only preferences, cache-key caveats; Advisor classes it as an architecture change needing Owner approval (AGENTS.md §7). Interim without approval: (c) roll back the gate, keep QA-UIB4-3 open. Bidi: strip the 12 Bidi_Control characters from untrusted display fragments before isolation; keep raw values for editing/storage. Acceptance thresholds proposed (Arabic p75 LCP ≤2.5 s and ≤ English +300 ms; CLS ≤0.10). Orchestrator: (c) + bidi dispatched as UI-B4R2; (a) raised with the Owner.
   UI-B9a questions answered by the orchestrator (routine scope decisions): (1) no request-level proxy for invalid IDs / disabled demo URLs — proxy is part of the pending Owner architecture decision (locale routing) and would duplicate the demo-flag gate; document the Next 16.4.1 empty-body 404 for dynamic-layout notFound() as a known limitation (QA-UIB2R-2). (2) no changes to session/project transports or the workspace layout; reuse exported providers/hooks, derive lazily, document remaining duplicate requests as a UI-B9b follow-up.
   2026-12-11 ~09:15 UTC: Codex usage limit again ("try again at 1:56 PM"). UI-B5R (commits through `bf386a9`) and UI-I1 (mid-merge, staged resolutions) continued on Opus under the standing fallback in new threads; UI-B9a (uncommitted WIP in t3-4d77d178) held for Codex to keep Opus load at 5 concurrent threads; scheduled resume 14:00 UTC.

2026-12-11 09:23 UTC: UI-Q8 completed — **PASS_WITH_FINDINGS** for UI-B8 at `724b321` (0 Critical/High/Medium, 2 Low, 6 Info). Typecheck, eslint, prettier, non-web build, architecture, api-client pass; web tests 263/263; web build passed on retry (QA-UIB2-1). Runtime against a fake upstream: truth boundary (server-reported progress only, cancel confirmed by server), retry request IDs, start-blocking validation, signed URLs never persisted or leaked (no Referer), job/project isolation (real 404s, identical foreign/nonexistent message, single SSE connection), demo isolation (404 unless flag exactly `enabled`; 0 upstream requests in demo). axe 0 across 120 runs. Sample MP4s confirmed synthetic title cards with only standard encoder metadata; demo-route only, but shipped in the production image (QA-UIB8-3 Info). Findings: QA-UIB8-1 Low (live receipt/dialog always say "H.264 / AAC"; render worker emits AAC only when the timeline has audio, `workers/render-worker/src/infrastructure/strategy.ts:185`), QA-UIB8-2 Low (demo renders route with invalid `?job=` returns 200 + not-found page instead of 404 when demo enabled), QA-UIB8-3..7 Info. Not run: Docker e2e (static selector check only), Firefox/WebKit/screen reader/Lighthouse, full CI parity, unsaved-changes blocker (needs B3 integration). Report `.local/ui-program/qa/ui-q8/report.md`. UI-B8R queued for the Codex reset; B8 integrates into `feat/ui-product-experience` after UI-I1.

2026-12-11 ~09:30 UTC — **Owner rules** (written into AGENTS.md §1): at most 3 subagents run in parallel across all providers; use low effort for tasks known to be simple, to conserve Claude usage. Four Opus delegates were active (UI-Q7, UI-I1, UI-B4R2, UI-B5R). UI-B5R was steered to commit a `wip:` checkpoint and pause, and resumes in its own thread when a slot frees. Scheduled tasks `e88cadb2…` (UI-B9a, 14:00 UTC) and `dfa64be5…` (UI-B8R, 14:05 UTC) were updated to count active delegates first and respect the cap. Priority for free slots: UI-B9a, UI-B5R, then QA re-checks.

UI-B5R paused cleanly (~09:35 UTC). `ui/b5-media` is still at `bf386a9`. No WIP commit was needed: no files had been edited since the previous run. No servers are left running. The previous run's 11 commits (`e1d83f7..bf386a9`) were reviewed but are not yet verified by tests or browser. Remaining:

- fix the gap where an event for a job the page has not seen yet is dropped (a fresh upload stays "Queued"); add a test
- run all checks and the after-performance runs (perf, perf-event, perf-pages <200 ms long tasks, regressions)
- run the axe matrix
- check focus visibility
- write the evidence README and report
  Active delegates: UI-Q7, UI-I1, UI-B4R2 (3/3). UI-B5R resumes in its own thread when a slot frees.

2026-12-11 ~09:50 UTC — **UI-I1 IMPLEMENTED.** `feat/ui-product-experience` is now at merge `3c0d42c` (parents e1d83f7, 378b341) plus `ce929c8` (ruler tick labels clipped at 390 px). Implementer: claudeAgent / claude-opus-5-5 / high (Codex limit switch). Resolutions:

- history-port: B5 archive methods optional, B3 timeline undo/redo required; live returns NO_BACKEND_API, DEMO_ONLY or PLANNER_NOT_CONFIGURED
- one demo history adapter
- demo op key `history.undo` → `history.undoChange` for archived changes
- archived runs hidden from the editor drawer
- label for the `awaiting-approval` status

Claimed results: typecheck; tests 294/294; build (2nd attempt); non-web build 13/13; architecture 0; prettier, eslint, api-client; axe 0 in 22 audits; no horizontal overflow. Evidence: `.local/ui-program/evidence/ui-i1/`. Dispatched **UI-QI1**: independent QA of 3c0d42c + ce929c8, claudeAgent / claude-opus-5-5 / effort high (echoed), new thread. Active: UI-Q7, UI-B4R2, UI-QI1 (3/3).

**Owner decision 2026-12-11: cookie-selected EN/AR localized rendering CONDITIONALLY APPROVED** (full conditions in `.local/ui-program/advisor/ui-a2-contract.md`):

- one codebase, with shared components and dictionaries
- same app URLs
- validated `en|ar` cookie, English default
- no flash, hydration mismatch or CLS
- cache isolation; the cookie never used for auth
- no blanket static→dynamic move
- editor timeline and playback not mirrored
- ADR required
- Advisor validation of Next 16.4.1, build, deployment and caching required before committing to the design
- Figma and frontend both updated for EN/AR

New DAG:

| ID      | Task                                                                                                                                         | Agent                                                                           | Depends on                                      | State   |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- | ------- |
| UI-A2   | Advisor validation of the approved locale direction + draft ADR-009                                                                          | codex / gpt-6.2-astra / high (+ Scout codex / gpt-6-luna / high, one at a time) | — (Codex reset ~13:56 UTC)                      | PENDING |
| UI-ADR9 | Commit ADR-009 "Cookie-selected localized rendering" on the integration branch                                                               | orchestrator                                                                    | UI-A2                                           | PENDING |
| UI-06   | Figma: EN/AR consistency (AR/RTL variants for every screen group, language switcher and its states, editor timeline kept LTR, shared tokens) | codex / gpt-6.2-sol / high (Figma, Codex only)                                  | UI-A2                                           | PENDING |
| UI-L1   | Implement the locale rendering per ADR-009 on the integrated branch                                                                          | codex / gpt-6.2-sol / high (Opus on limit)                                      | UI-ADR9; integration of B8R, B7, B5R, B4R2, B9a | PENDING |
| UI-QL1  | Independent QA of UI-L1 against the Owner's 12-point list                                                                                    | claudeAgent / claude-opus-5-5 / high                                            | UI-L1                                           | PENDING |

2026-12-11 ~10:00 UTC — **UI-Q7 completed: PASS_WITH_FINDINGS** for UI-B7 at `c23d4dc` (1 Medium, 5 Low, 3 Info, no security finding).

- Checks: typecheck, eslint, prettier, api-client, diff-check; tests 292/292; non-web build; architecture (765 modules); web build passed on retry; axe 0 in 96 cases; panels open in 115–250 ms with 600 clips and 500 cues.
- Verified: live cues read-only; caption routes use the exact timeline hash; 409 → conflict state; hostile cue text contained; edit-guard lock released after every failure; truth boundary (live Effects/Audio/Assets unavailable, no API calls, no microphone); demo flag gate.
- Findings:
  - QA-UIB7-1 Medium: unsaved live caption style edits are reset by an unrelated timeline save (regression, `caption-controls.tsx:56-58`).
  - QA-UIB7-2 Low: video-track lock disables the demo audio panels; no guard tests for the `panel` intent.
  - QA-UIB7-3 Low: focus and drafts lost when a breakpoint moves the inspector.
  - QA-UIB7-4 Low: SRT entity-encodes `& < >`.
  - QA-UIB7-5 Low: Arabic UI shows English notes' full stop at line start.
  - QA-UIB7-6 Low: F/05 "evidence unavailable" not built, while docs claim it.
  - Info: QA-UIB7-7..9.
- Report: `.local/ui-program/qa/ui-q7/report.md`.
- **UI-B7R** contract written (`.local/ui-program/contracts/ui-b7r.md`), queued for the Codex reset (codex / gpt-6.2-sol / high; Opus fallback).
- **UI-B5R resumed** in its own Opus thread (claudeAgent / claude-opus-5-5 / high). Active: UI-B4R2, UI-QI1, UI-B5R (3/3).

2026-12-11 ~10:05 UTC — **Claude 5-hour limit hit again** (resets 13:50 UTC). UI-QI1, UI-B4R2 and UI-B5R stopped mid-run in their own threads; their worktrees are intact. Codex is also limited until ~13:56 UTC, so no delegate is running.

Scheduled task `e88cadb2…` (14:00 UTC) resumes up to 3 threads in this order: UI-QI1, UI-B4R2, then UI-B9a (Codex). If Codex is still limited, UI-B5R takes the third slot. Freed slots then go, in order, to UI-B5R, UI-A2 (2 slots), UI-B7R, UI-B8R and UI-06. The scheduled steps for UI-B8R (14:05), UI-A2 (14:10) and UI-B7R (14:15) each check for a free slot first and reschedule if none is free.

To conserve Claude usage, queued implementation stays on Codex, and the Opus fallback is used only when Codex is limited and a slot is free.

2026-12-11 14:00 UTC (scheduled task `e88cadb2…`): no delegates were running. Resumed in their own threads:

- **UI-QI1:** claudeAgent / claude-opus-5-5 / high.
- **UI-B4R2:** claudeAgent / claude-opus-5-5 / high.
- **UI-B9a:** codex / gpt-6.2-sol / high; WIP checkpoint first; told not to start locale routing.

Active: 3/3. Still queued: UI-B5R, UI-A2, UI-B7R, UI-B8R, UI-06. The scheduled steps at 14:05, 14:10 and 14:15 will find no free slot and reschedule. Freed slots are filled on completion notifications.

2026-12-11 ~14:40 UTC — **UI-B4R2 IMPLEMENTED.** `ui/b4-workspace-opus` is at `34456f2` (claudeAgent / claude-opus-5-5 / high). Two commits:

- **`aab57f9`:** rolls back the body gate (option c). The boot script is constant-only again: 388 bytes, `sha256-ncMIXQ8Ok8NQ5Y1a4cKHpYd3zLXcQKs0gOyGqnRsqGA=`. QA-UIB4-3 is documented as an open gap.
- **`34456f2`:** adds the shared bidi display helper `presentation/text/display-text.ts`. It is wired into `isolate()`, project-name sinks, `<bdi>` elements and string sinks; raw values are kept.

LCP/CLS claimed, Arabic mobile:

| Page    | LCP before → after | CLS before → after                    |
| ------- | ------------------ | ------------------------------------- |
| sign-in | 2180 → 604 ms      | 0.169 → 0.035                         |
| welcome | 2056 → 660 ms      | 0.398 → 0.263 (the open-gap baseline) |

Other claimed results:

- Checks pass; 292 tests.
- Build passed on retry.
- axe 0 in 32 runs.
- Graphify went from 11,138 to 11,158 nodes.
- Evidence: `.local/ui-program/evidence/ui-b4r2/`.

**UI-Q4R2 dispatched**: QA re-check in the UI-Q4R QA thread, claudeAgent / claude-opus-5-5 / high. That thread is a QA thread, not the implementer. It is chosen ahead of UI-B5R because a round-2 failure must escalate to the Owner, so the result should come early.

Active: UI-QI1, UI-B9a, UI-Q4R2 (3/3).

2026-12-11 14:05 UTC (scheduled task `dfa64be5…`): 3/3 slots active (UI-QI1, UI-B9a, UI-Q4R2), so UI-B8R was **not dispatched**. Its contract is saved at `.local/ui-program/contracts/ui-b8r.md`.

To save Claude usage, I disabled the slot-polling scheduled steps for UI-A2 (`23163699…`) and UI-B7R (`fd50be5f…`) rather than rescheduling them every 30 minutes. Completion notifications already wake the orchestrator, which fills each freed slot from this queue: UI-B5R → UI-A2 (2 slots) → UI-B7R → UI-B8R → UI-06.

2026-12-11 ~15:00 UTC — **UI-QI1: PASS_WITH_FINDINGS.** `feat/ui-product-experience` at `ce929c8` (merge `3c0d42c` + ruler fix) is **VERIFIED** (0 Critical/High/Medium, 4 Low, 2 Info).

Verified:

- **Merge resolutions:** checked with `--remerge-diff`.
- **Live mode is honest:** PLANNER_NOT_CONFIGURED / NO_BACKEND_API / DEMO_ONLY, never success.
- **Test lists:** exactly the union of both parents, nothing dropped (238+265−231=272 pairs).
- **Nothing lost:** 71 of the 75 single-side files are byte-identical to their side.

Checks: typecheck; tests 294/294; eslint; prettier (43); non-web build 13/13 forced; architecture; api-client; diff-check; web build on retry. Browser: 16 flows, axe 0 in 64 audits, 0 px overflow, live GET-only. Demo flag is exact; `demo_` IDs are rejected on live.

Findings go to the UI-B9b backlog:

- **QA-UII1-1 Low:** the docs/ui/media.md sentence about editor runs appearing in the Runs tab is wrong.
- **QA-UII1-2 Info:** the README misstates live-capabilities.ts.
- **QA-UII1-3 Low:** the scrubber focus ring is clipped at 1440 (pre-existing B3).
- **QA-UII1-4 Low:** English run titles and plan lines are not isolated in Arabic (pre-existing).
- **QA-UII1-5 Info:** the last ruler label is fully clipped.
- **QA-UII1-6 Low:** no tests for the live approve/undo outcomes, DEMO_ONLY, the archived filter or the op-key split.

Not run: the CI workflows, e2e, non-Chromium browsers. Report: `.local/ui-program/qa/ui-qi1/report.md`. UI-I1 → COMPLETED.

**UI-B5R moved back to Codex**, codex / gpt-6.2-sol / high, in the original UI-B5 thread, to save Claude usage. It has the Opus thread's handoff; that thread is idle and kept for reference.

Active: UI-B9a, UI-Q4R2, UI-B5R (3/3). Queue: UI-A2 (2 slots) → UI-B7R → UI-B8R → UI-06; then integration of B8R, B7R, B5R, B4R2, B9a into feat; then UI-L1 and UI-B9b.

2026-12-11 ~15:30 UTC — **UI-Q4R2: PASS_WITH_FINDINGS** (4 Info). Both round-1 failures are resolved at `34456f2`. UI-B4R2 is **VERIFIED**, and the QA-UIB4R-1 and QA-UIB4R-2 findings are closed.

- **Arabic LCP:** 624 ms on sign-in (English 628 ms) and 668 ms on welcome (English 660 ms). Before the fix it was 2200 ms and 2020 ms.
- **CLS:** back to the baseline of 0.035 on sign-in and 0.263 on welcome. The welcome figure is the open QA-UIB4-3 gap, which UI-L1 will close.
- **Bidi helper:** the direct attack and all sinks in EN and AR passed; raw values are preserved.
- **Checks:** typecheck, eslint, prettier, architecture, api-client; tests 292/292; build passed on retry; axe 0 in 36 runs.

Info findings, sent to the B9b and L1 backlog:

- QA-UIB4R2-1: the "pending Owner approval" wording is stale.
- QA-UIB4R2-2: zero-width-only names show as blank.
- QA-UIB4R2-3: search matches the raw name.
- QA-UIB4R2-4: rename shows the raw value, and line breaks are stripped by the input.

Report: `.local/ui-program/qa/ui-q4r2/report.md`.

**Integration:** the orchestrator merged `ui/b4-workspace-opus` into `feat/ui-product-experience` as **`1ef9fb6`**.

- The only conflict was the package.json test list; I resolved it to the union (three new tests added; tsconfig globs already covered them).
- typecheck passed; web tests 333/333; lint-staged and commitlint passed. The author is the repo-local agent identity.

**UI-B7R dispatched** to the original UI-B7 Codex thread (codex / gpt-6.2-sol / high) per `.local/ui-program/contracts/ui-b7r.md`.

Active: UI-B9a, UI-B5R, UI-B7R (3/3). Queue: UI-A2 (2 slots) → UI-B8R → UI-06.

2026-12-11 ~15:50 UTC — **UI-B9a IMPLEMENTED** on `ui/b9a-global-states` at `69a86e1` (base e1d83f7; commits 5e74415 wip, 1257251, 69a86e1; codex / gpt-6.2-sol / high).

Claimed (unverified until QA):

- Criteria:
  - system states and notifications are partial: the empty-body 404 for invalid dynamic IDs is documented, and the persistent account inbox is marked planned;
  - palette, shortcuts, job tray and demo reset are implemented;
  - the editor shell's global mounts are deferred to integration.
- Tests 272/272.
- Checks: frozen install, typecheck, eslint, prettier, architecture, api-client and non-web builds 13/13 pass; web build passed on retry.
- axe 0 in 134 cases; Firefox smoke passed. A tool outage interrupted the final boundary rerun at 40 of 60 cases (all 40 passed).
- The `wip:` checkpoint bypassed commitlint; it is squashed before publishing.

Its last 3 test processes were left running (PIDs 253229–253231, cwd the B9a worktree). The orchestrator stopped them by PID.

Dispatched **UI-Q9a**: independent QA, claudeAgent / claude-opus-5-5 / high (echoed), new thread.

**UI-B7R BLOCKED (tool):** the Codex thread failed with `gRPC code-mode host timed out waiting for session opening response`, even on a minimal probe, and made no edits. Retried once in the same thread with a stop-on-probe-failure instruction. This is a tool outage, not a usage limit, so the standing Opus switch does not apply automatically.

Active: UI-B5R (Codex), UI-B7R retry (Codex), UI-Q9a (Opus) — 3/3.

2026-12-11 ~16:20 UTC — **Incident: runaway test process.**

- **What happened:** UI-B5R (Codex) committed `e3a9350` and `955fcbd` (discovery of inspection jobs not yet seen), then its runtime stalled. A `node --test` run of `media-library.test.js` in the B5 worktree had grown to about 9 GB RSS on the 15 GB host. Memory starvation is the likely cause of the Codex `code-mode host timed out` failures in UI-B5R, UI-B9a and UI-B7R (twice; BLOCKED_TOOL, no edits).
- **What I did:** I stopped the B5 worktree's leftover processes by PID, after checking each one's cwd was that worktree. Free memory went from about 1 GB to 8 GB.
- **Reproduction:** with a 2 GB heap cap the test never finishes; I killed it at 240 s. It hangs at the subtest "an unmatched burst discovers only current-page sources without a job". This is treated as a B5R defect, likely an unbounded discovery loop.
- **Follow-up:** I sent the diagnosis and fix bounds back to UI-B5R (Codex). Both UI-B5R and UI-B7R must now run tests under `NODE_OPTIONS=--max-old-space-size=2048` with `timeout 300`. I retried UI-B7R on Codex.
- **Earlier the same session:** UI-B9a's leftover servers were already stopped. UI-B9a's follow-up message confirms its runner exited.

Active: UI-Q9a (Opus), UI-B5R (Codex), UI-B7R (Codex) — 3/3.

Lesson for the contracts: every implementer and QA contract now requires a memory cap and a timeout on test runs.

2026-12-11 ~16:50 UTC — **UI-B7R IMPLEMENTED** on `ui/b7-panels` at `a8da5e5` (codex / gpt-6.2-sol / high; the retry succeeded once host memory was freed).

- **QA-UIB7-1 fixed:** the caption draft survives a split, and the next save uses the new timeline hash. A regression test covers preserving the draft and resetting it when the saved style changes.
- **QA-UIB7-2 to -5 fixed:**
  - track locks scoped per track;
  - focus and drafts kept across breakpoints;
  - SRT keeps literal text, VTT keeps its escaping, and the rounding rule is documented;
  - Arabic notes read in the correct direction.
- **QA-UIB7-6:** left as a documented gap. The API's 409 response does not distinguish missing analysis from a version conflict.
- **Implementer-reported results:** 293 tests with a memory cap; all checks pass; the build passed on retry; axe found 0 violations in 32 cases. Contrast items flagged "needs review" are for QA.

Dispatched **UI-Q7R**: a QA re-check in the UI-Q7 QA thread (claudeAgent / claude-opus-5-5 / high).

Active: UI-Q9a, UI-B5R, UI-Q7R (3/3). Queue: UI-A2 (2 slots) → UI-B8R → UI-06.

2026-12-11 ~17:20 UTC — **UI-B5R IMPLEMENTED** on `ui/b5-media` at `8885900` (codex / gpt-6.2-sol / high; earlier part on claudeAgent / claude-opus-5-5 / high). The discovery hang is fixed: one debounced discovery pass for current-page sources with no known job.

Claimed results for 600 files:

| Measure                         | Before | After |
| ------------------------------- | ------ | ----- |
| Initial preview signs           | 600    | 9     |
| Inspection reads                | 600    | 24    |
| Extra reads per known-job event | 600    | 0     |
| Longest scroll task             | 594 ms | 95 ms |

- Both 25-page walks stayed under 200 ms.
- Checks: 270 tests (memory-capped); all checks pass; web build passed on retry; axe 0 in 112 cases; focus visible.
- QA-UIB5-2/-11 are deferred to the bidi helper in B9b.

Dispatched **UI-Q5R**: QA re-check in the UI-Q5 QA thread (claudeAgent / claude-opus-5-5 / high), with root-causing the discovery hang as the top priority.

Active: UI-Q9a, UI-Q7R, UI-Q5R (3/3, all Opus QA). Queue: UI-A2 (2 slots) → UI-B8R → UI-06.

2026-12-11 ~17:40 UTC — **UI-Q9a: PASS_WITH_FINDINGS** for UI-B9a at `69a86e1` (3 Low, 6 Info). UI-B9a is **VERIFIED**.

Checks QA ran:

- typecheck, eslint, prettier, the non-web build (13/13), architecture and api-client: pass
- tests: 272/272
- web build: passed on retry
- axe: 0 in 72 runs

Behaviour QA verified:

- HTTP statuses are correct, and the empty-body 404 is documented accurately.
- Session expiry keeps the return path.
- CLS is 0 when project and editor pages load.
- Palette: focus trap and restore; shortcuts are suppressed in editable fields; viewers lose settings; no live mutations.
- Stream: one shared connection, project scoping, backoff to 5 s.
- Demo reset: clears only the `editagent-demo:` prefix; the flag check is exact; 0 upstream requests.

Findings, all to the UI-B9b backlog:

- QA-UIB9a-1 Low: notification history resets on every page change inside a project (keyed on pathname).
- QA-UIB9a-2 Low: Ctrl+K and `?` don't work on an Arabic keyboard layout.
- QA-UIB9a-3 Low: the offline banner promises a local draft that live mode doesn't keep.
- Info: no cap on the `Retry-After` wait; a malformed list shows "Page unavailable"; the `wip:` commit (squash); the project header bidi spoof (B9b helper adoption); the top bar wraps at 390 px; every project page holds the stream open.

Report: `.local/ui-program/qa/ui-q9a/report.md`.

**UI-A2 restructured to fit the 3-slot cap.** The orchestrator dispatches the Scout first: **UI-A2-S1**, codex / gpt-6-luna / reasoningEffort high (echoed), 1 slot. It collects the facts and the real `next build` route table in the integration worktree, written to `.local/ui-program/advisor/ui-a2-scout-facts.md`. The Advisor then runs alone, on 1 slot, from those facts. This is allowed by AGENTS.md §1: the orchestrator may run the Scout first.

The B9a merge into `feat` is held until the Scout's build in the integration worktree finishes.

Active: UI-Q7R, UI-Q5R, UI-A2-S1 (3/3).

2026-12-11 ~18:00 UTC — **UI-Q7R: PASS** for UI-B7R at `a8da5e5`. All six Q7 findings are fixed and no regressions were found. UI-B7 and UI-B7R are **VERIFIED**.

- **Checks:** typecheck, eslint, prettier, api-client and diff-check pass. Web tests 293/293 pass, with the memory cap. Non-web build and architecture pass. Web build passed on retry. axe found 0 violations in 32 cases; the lowest real contrast ratio is 6.51:1.
- **Info:** QA-UIB7R-1: SRT now keeps `<i>`-style tags, which players render as formatting. This is the accepted trade-off. QA-UIB7R-2: a measurement artefact on the "Guide" badge.
- **Not run:** CI workflows, Firefox/WebKit, and the light theme or 1024 px in the axe re-run.
- **Report:** `.local/ui-program/qa/ui-q7r/report.md`.

**Merge order:** `ui/b7-panels` waits for the Scout's build in the integration worktree to finish before it is merged into `feat`.

**UI-B8R dispatched** to the original UI-B8 Codex thread (codex / gpt-6.2-sol / high), per `.local/ui-program/contracts/ui-b8r.md`, with the memory cap.

Active: UI-Q5R, UI-A2-S1, UI-B8R (3/3).

2026-12-11 14:58 UTC (measured with `date -u`). Correction: the entries above stamped "~15:00" through "~18:00 UTC" carried estimated times and are late. All of those events happened between 14:00 and 14:58 UTC. The order of events is correct.

**UI-A2-S1 COMPLETED:** Scout (codex / gpt-6-luna / high). Facts are in `.local/ui-program/advisor/ui-a2-scout-facts.md`. The real `next build` route table was captured; the build passed on retry, and Next was not upgraded.

**Integration (orchestrator)** into `feat/ui-product-experience`:

- `4afcae8` merges `ui/b7-panels` (a8da5e5, verified by UI-Q7 and UI-Q7R). Conflicts:
  - the package.json test list: union, adding editor-panels.test;
  - the doc comment in demo/history-adapter.ts. B7's `timelines.undo()/redo()` history was kept, and the archived-run behaviour is intact.
  - Typecheck passed, and tests ran 339/339 under the memory cap.
- `5941dbb` merges `ui/b9a-global-states` (69a86e1, verified by UI-Q9a). Conflicts:
  - shell.tsx: kept the `mainRef` focus target and added `<OfflineBanner />`;
  - docs/ui/README.md: union, then formatted with prettier;
  - package.json: union, adding global-states.test.
  - Typecheck passed, and tests ran 351/351.
- Both merges ran lint-staged and commitlint and used the repo-local author.

**UI-B8R:** the Codex run hit its usage limit; Codex resets at 19:00 UTC. Under the standing authorization I moved it to **claudeAgent / claude-opus-5-5 / high**, in a new implementer thread (not a QA thread). UI-A2 (Advisor, Codex only) is rescheduled to 19:05 UTC as task `23163699…` and needs 1 slot, because the Scout facts already exist. UI-06 (Figma) also waits for Codex.

Active: UI-Q5R, UI-B8R (Opus): 2/3.
Remaining merges into feat: B5R (after UI-Q5R), then B8R (after its QA). Then UI-B9b (final integration and backlog) and UI-L1 (locale, after ADR-009).

UI-B8R IMPLEMENTED: commit `9919c39` on `ui/b8-export`, made by claudeAgent / claude-opus-5-5 / high (Codex limit switch).

Fixes:

- QA-UIB8-1: live screens show only `MP4 · H.264`.
- QA-UIB8-2: an `@guard` parallel-route slot in the `[demoId]` layout returns a real 404 for hostile `?job=` values. The Codex draft used `generateViewport`; its 404 check still returned 200, so it was replaced.
- QA-UIB8-4/-5/-6/-7: fixed.

Checks: 268/268 tests; typecheck, eslint, prettier, architecture and api-client pass; build passed on retry. Not run: live runtime and browser checks, Arabic, 390 px and axe.

Dispatched UI-Q8R: QA re-check in the UI-Q8 QA thread (claudeAgent / claude-opus-5-5 / high). It focuses on the parallel-route guard and re-runs the live checks.

Active: UI-Q5R, UI-Q8R (2/3). One slot is held for UI-A2 at 19:05 UTC.

UI-Q8R: **PASS_WITH_FINDINGS** for UI-B8R at `9919c39` (2 Info). All six in-scope Q8 findings are fixed. UI-B8 and UI-B8R are now **VERIFIED**.

- **Checks:** typecheck, eslint, prettier, architecture and api-client pass; tests 268/268; build passed on retry.
- **Runtime:** live no longer claims AAC; the `@guard` slot gives a real 404 on hostile `?job=` and 200 on valid or sibling routes and on hard reload; the demo survives client navigation.
- **Regressions:** none against the Q8 checks.
- **axe:** 0 violations in 24 runs.
- **Info findings:**
  - QA-UIB8R-1: a client navigation from a hostile `?job=` to a valid one on the same path keeps "Page not found". This is Next's not-found boundary behaviour.
  - QA-UIB8R-2: the Arabic labels for "Video codec" and "Encoding video" are identical.
- Report: `.local/ui-program/qa/ui-q8r/report.md`.

**Integration `ac0ab58`** (orchestrator): merged `ui/b8-export` into `feat/ui-product-experience`. Conflicts were semantic, in 5 files:

- project-route and project-screen: union of B5's media detail and run panel with B8's render workspace;
- demo-workspace-client: B8's single workspace boundary (parent check) wraps B9a's loading kind, global controls and offline banner;
- demo-workspace: union of imports and props; non-sample runs use B8's `DemoRuns` (DemoHistory was removed by B8); renders use RenderWorkspace;
- package.json: union.

Fixes made during the merge:

- Ran `next typegen` to refresh stale `.next` route types for the `@guard` slot.
- One test failed with `ReferenceError: self is not defined`, because next/link prefetch ran in happy-dom. B8 changed the demo editor link from `<a>` to `<Link>` so client navigation keeps the demo state. I added `self` to the test DOM setup.

Results: typecheck passed, tests 366/366, eslint passed, lint-staged and commitlint passed.

Because this merge had semantic conflicts, it needs independent QA. Plan: one combined **UI-QI2** over `4afcae8`, `5941dbb`, `ac0ab58` and the coming B5R merge, run after UI-Q5R. One combined run saves Claude usage.

Active: UI-Q5R (1/3). UI-A2 is scheduled for 19:05 UTC.

2026-12-11 15:20 UTC — **UI-Q5R: PASS_WITH_FINDINGS** for UI-B5R at `8885900` (2 Low, 2 Info). UI-B5 and UI-B5R are **VERIFIED**.

- **Memory incident root cause:** a test artefact, not a product loop. The "retry keeps focus" test compared DOM elements inside a polling wait. Each failed attempt made `assert` format the whole simulated DOM, and RSS reached 9.7 GB even with the heap cap. A code swap confirmed it: product discovery is bounded.
- **Measured:** 9 preview signs, 24 reads, 0 extra reads per known-job event, no long tasks. The 25-page walk peaked at 84 ms. Upload went Queued → Probing in 2.6 s.
- **Checks:** typecheck, eslint, prettier, non-web build, architecture (749 modules) and api-client pass. Tests 270/270, peak 567 MB. The web build passed on retry. axe: 0 in 120 runs.
- **Findings:**
  - QA-UIB5R-1 Low: discovery has no per-source backoff under a steady event stream (48 req/s).
  - QA-UIB5R-2 Low: the status filter only covers pages already viewed, and the docs overclaim.
  - QA-UIB5R-3 Info: 103 DOM-element comparisons remain, and the runner has no per-test timeout.
  - QA-UIB5R-4 Info: demo-workspace.tsx:265 has no bidi TODO.
- **Deferred to UI-B9b:** QA-UIB5-2 and QA-UIB5-11, which still reproduce.

**Integration `cc083ed`** (orchestrator): merges `ui/b5-media`. The only conflict was docs/ui/media.md. Resolved as the union, dropping the false claim that editor runs appear in the Runs tab (QA-UII1-1, now fixed) and stating the actual behaviour. Typecheck passes; tests 376/376.

All verified batches are now on `feat/ui-product-experience` at `cc083ed`.

Dispatched:

- **UI-QI2:** independent QA of the integration merges 4afcae8, 5941dbb, ac0ab58 and cc083ed. claudeAgent / claude-opus-5-5 / high (echoed), new thread.
- **UI-B9b split into two disjoint halves**, each in a worktree created by the orchestrator from cc083ed:
  - **UI-B9b-E** (editor side), in `~/.t3/worktrees/yourEditor/b9b-editor` on branch `ui/b9b-editor`, per `.local/ui-program/contracts/ui-b9b-editor.md`. claudeAgent / claude-opus-5-5 / high (echoed); switched because Codex is limited until 19:00 UTC. Scope: export wiring, global mounts in the editor, editor bidi, QA-UIB3R-1/2, QA-UII1-3/5/6, QA-UIB8R-1/2.
  - **UI-B9b-W** (workspace, media and global), in `~/.t3/worktrees/yourEditor/b9b-workspace` on branch `ui/b9b-workspace`, per `.local/ui-program/contracts/ui-b9b-workspace.md`. Queued for Codex after 19:00 UTC. Scope: media and runs bidi (QA-UIB5-2/-11, QA-UIB5R-4), QA-UIB5R-1/2/3, a test-runner timeout, QA-UIB9a-1/2/3 and Info items, QA-UIB4R2-2, QA-UIB4R-4/5, QA-UIB1R-1.
  - Common rules for both: `.local/ui-program/contracts/ui-b9b-common.md`.
- Scheduled step `23163699…` (19:05 UTC) dispatches UI-A2 and then UI-B9b-W as slots free.

Active: UI-QI2, UI-B9b-E (2/3, both Opus).

2026-12-11 ~15:30–18:50 UTC: Claude 5-hour limit hit again. UI-QI2 and UI-B9b-E stopped mid-run, and orchestrator compaction also failed. At the 18:50 UTC reset both were resumed in their own threads (claudeAgent / claude-opus-5-5 / high). The scheduled step `23163699…` at 19:05 UTC fills the third slot with UI-A2 (Codex), and UI-B9b-W follows on the next completion. Active: UI-QI2, UI-B9b-E (2/3).

2026-12-11 ~18:55 UTC — **Owner rules**, written into AGENTS.md §1:

- **(1) One task, one fresh session.** No new task goes into a thread that holds an earlier task's context. A thread may continue only to resume its own interrupted task. The earlier practice of reusing QA and implementer threads for re-checks and remediation (UI-Q4R2, Q5R, Q7R, Q8R, B7R, B8R) stops from now on.
- **(2) Weekly-limit guard.** At 20% or less of the Claude weekly limit remaining, only the orchestrator uses Claude, QA moves to codex / gpt-6.2-sol / high in a fresh session, and the Opus fallback is suspended. The orchestrator cannot observe the percentage, so the guard applies when the Owner reports it or a warning shows it.

Current runs:

- UI-QI2 and UI-B9b-E continue in their own sessions; these are resumes of the same task.
- The queued UI-A2 and UI-B9b-W are new `delegate_task` sessions.

2026-12-11 19:02 UTC — **UI-QI2: PASS_WITH_FINDINGS** (2 Low, 2 Info). The integration merges 4afcae8, 5941dbb, ac0ab58 and cc083ed are **VERIFIED**.

What QA confirmed:

- Every single-side file is byte-identical to its parent, and the test lists are exact unions.
- Checks pass: typecheck, eslint, prettier, diff-check, non-web build, architecture, api-client. Tests 376/376. The web build passed on retry.
- In the browser:
  - the demo workspace survives the next/link round trip;
  - there is one palette;
  - the `@guard` 404s still work, and the flag match is exact;
  - media, runs and renders work in live and demo;
  - there is one offline banner per page;
  - the tray and the render progress share one SSE connection;
  - axe found 0 violations in 32 states;
  - live mode sends GET only, and demo sends 0 upstream requests.

Findings:

- **QA-UII2-1 (Low):** demo `runs/<bogus>` and `media/<bogus>` stream a 200 instead of a 404. The `[demoId]` client boundary swallows `notFound()`. Fix: `@guard` children.
- **QA-UII2-2 (Low):** the media.md:40 sentence I wrote in cc083ed is false. Editor runs DO appear in the Runs tab, because the workspace is kept across navigation.
- **QA-UII2-3 (Info):** global-states.md:37 says the editor uses AppShell.
- **QA-UII2-4 (Info):** three stacked offline notices in the demo editor.

Routing: UII2-1 and UII2-2 were appended to the UI-B9b-W contract. UII2-3 and UII2-4 were steered into UI-B9b-E, as the same task in the same session.

Note: QA restored two generated files (`src/generated/schema.ts`, `client.ts`) with `git checkout`, after its own interrupted `check:api-client` run left them half-written. The worktree was clean before and after. Report: `.local/ui-program/qa/ui-qi2/report.md`.

Codex reset at 19:00. Dispatched as new sessions, and disabled the 19:05 scheduled step:

- **UI-A2 Advisor:** codex / gpt-6.2-astra / reasoningEffort high (echoed). It works from the Scout facts and may spawn at most one Scout at a time.
- **UI-B9b-W:** codex / gpt-6.2-sol / reasoningEffort high (echoed), worktree b9b-workspace.

Active: UI-B9b-E (Opus), UI-A2, UI-B9b-W — 3/3.

2026-12-11 19:08 UTC — **Codex weekly usage limit hit. It resets 2026-12-17 11:37 per the error message.** UI-A2 (Advisor) and UI-B9b-W (Codex) both failed about 5 minutes into their runs.

Impact:

- **UI-B9b-W:** switched to **claudeAgent / claude-opus-5-5 / high**, a new session, under the standing authorization (code implementation). Told to review any partial Codex edits in b9b-workspace before keeping them.
- **UI-A2 (Advisor, gpt-6.2-astra), Advisor Scouts (gpt-6-luna), UI-06 (Figma, Codex-only plugin):** BLOCKED until 2026-12-17. AGENTS.md forbids substituting the Advisor model without Owner authorization. Owner decision requested.
- **UI-A2 partial result** (Advisor's last message before the limit, unverified): in a scratch app, a prerendered `[locale]` route did not change language when the cookie changed, until refresh; the refresh then switched to Arabic and cleared the draft. A route with a stable segment preserved both the draft and focus. The Advisor was testing whether both can coexist under one root layout. **Implication for UI-L1:** switching language without losing unsaved edits is the hard requirement to design for.
- **Weekly-limit guard:** if the Claude weekly limit is also at or below 20%, QA would have to move to Codex, which is unavailable. QA would then stall until 2026-12-17.

Active: UI-B9b-E (Opus), UI-B9b-W (Opus) — 2/3.

2026-12-11 ~19:40 UTC — **Owner decisions:**

- The Advisor (UI-A2) and Figma (UI-06) run on **Codex only** and wait for the reset, 2026-12-17 11:37.
- The **Claude weekly limit is at or below 20%**, so the weekly-limit guard is in effect: from now on only the orchestrator uses Claude, QA runs on codex / gpt-6.2-sol / high in a new session, and the Opus fallback is suspended.

**UI-B9b-E IMPLEMENTED**: `9593041` on `ui/b9b-editor`, by claudeAgent / claude-opus-5-5 / high. The implementer reports:

- the export dialog is wired into the editor, with the unsaved/conflict blocker;
- global controls are mounted in the editor shell, on one SSE connection;
- editor bidi is cleaned up;
- QA-UIB3R-1/2, QA-UII1-3/5/6, QA-UIB8R-2 and QA-UII2-3/4 are fixed;
- the e2e specs were updated to click Start render.

Its checks: 384 tests and all local checks pass; the build passed on retry; 58 browser checks pass; axe found violations in 2 of 26 states (`scrollable-region-focusable` in global/shortcut-help.tsx, outside its scope). QA-UIB8R-1 was not done. Evidence: `.local/ui-program/evidence/ui-b9b-editor/`.

**UI-B9b-W IMPLEMENTED**: 5 commits, `05415bb`..`885684b`, on `ui/b9b-workspace`. The first part ran on Codex; the Opus fallback took over after the Codex weekly limit. The implementer reports:

- the bidi helper is adopted in media and runs;
- discovery backs off per source from 2 s to 30 s;
- the status-filter caption is honest;
- the test runner has timeouts (720 s default, 120 s for web);
- per-visit notifications;
- `event.code` shortcuts;
- honest offline copy;
- Retry-After is capped;
- the top bar takes one row at 390 px;
- zero-width names fall back to a default;
- `@guard` covers runs and media (QA-UII2-1), and the media.md text is corrected (QA-UII2-2).

Its checks: 380 tests and all local checks pass; the build passed on retry; axe found 0 violations in 20 scans. Not run: live-browser checks and the edited walking-skeleton spec. Evidence: `.local/ui-program/evidence/ui-b9b-workspace/report.md`.

**Integration** (orchestrator):

- `8db8785` merges ui/b9b-editor. It was a clean merge; the commit message was fixed after the commit-msg hook blocked the first attempt.
- `a7df6c5` merges ui/b9b-workspace. The global-states.md conflict was resolved by keeping W's stream-gaps line and E's editor-integration line.
- After `next typegen`: typecheck passes, tests 388/388, eslint and lint-staged pass.

**`feat/ui-product-experience` = a7df6c5** (local only, unpublished). Independent QA of the B9b merges is **pending**.

**State until 2026-12-17:**

- No subagents can run: Codex hit its weekly limit, and the Claude guard is active.
- Scheduled task `8e81d47b…` runs at 2026-12-17 11:45 UTC. It dispatches UI-QB9b (Codex QA), then UI-A2 (Advisor), then UI-06 (Figma), followed by ADR-009, UI-L1 and UI-QL1, and then the delivery docs.

2026-12-11 ~19:50 UTC: the Owner reports **Codex is reset and available**. The Dec 17 scheduled task `8e81d47b…` is disabled. The weekly-limit guard still applies, so the orchestrator is the only Claude user.

Dispatched in new sessions (echoed):

| Task    | Model                                        | Scope                                                                                      |
| ------- | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| UI-QB9b | codex / gpt-6.2-sol / reasoningEffort high   | QA of cc083ed..a7df6c5 (guard rule: QA on Codex, not an implementer thread)                |
| UI-A2   | codex / gpt-6.2-astra / reasoningEffort high | Advisor; was told the earlier partial result to verify                                     |
| UI-06   | codex / gpt-6.2-sol / reasoningEffort high   | Figma: Arabic RTL variants for every group, language-switcher component, LTR timeline kept |

UI-06 started in parallel rather than idle. Its switcher states are mechanism-neutral until UI-A2 reports.

Active: 3/3, all Codex.

2026-12-11 ~20:03 UTC: **Codex 5-hour limit hit**, resets 2026-12-12 00:48. UI-A2 and UI-06 failed mid-run. UI-QB9b was still running at that point and is expected to stop as well.

UI-A2 partial result (unverified): its probes kept an editor draft with mixed Arabic and English, and its selection, through three language switches, one of them with a stale prefetch in flight. A focused password field on a prerendered page survived a dictionary swap done in place, so sign-in and sign-up can stay static.

Scheduled task `fad8619c…` runs at 2026-12-12 00:55 UTC and resumes the failed Codex tasks in their own threads. The Opus fallback is not used, because the Claude weekly guard is active.

UI-QB9b also stopped on the Codex limit (~20:10 UTC). The scheduled task `fad8619c…` will resume it.

Partial observations, to be confirmed in its report:

- The top bar still wraps at 390 px in live mode. This contradicts the B9b-W claim.
- The standalone Renders dialog and receipt still render injected bidi controls in the project name. B8 export surfaces were outside both B9b scopes.
- Editor export passed: the unsaved-draft blocker sent zero render requests, and it shared one SSE connection with the tray.

2026-12-11 ~20:20 UTC — **Owner correction:** the Advisor answers questions that confuse the orchestrator; it is not for long tasks. AGENTS.md §1 is updated: short question lists only, and no prototyping, experiments, builds, plans or drafting.

UI-A2 had been run as a long task: its contract asked for the route table, prototypes, a full plan, a draft ADR and acceptance tests. That was a mistake. UI-A2 is now replaced by 5 concrete questions in `.local/ui-program/advisor/ui-a2-questions.md`, asked in a new session with the probe results passed in as evidence. The orchestrator writes ADR-009 from the answers. Any further prototyping belongs to the UI-L1 implementer.

2026-12-12 ~00:56 UTC: scheduled resume after the Codex 5-hour reset. The Claude weekly guard is active: only the orchestrator uses Claude. 3 subagents are active, which is the cap.

- UI-QB9b (codex / gpt-6.2-sol / high, QA thread separate from the implementers): was `failed` on the usage limit. Resumed in its own thread (same task, interruption resume).
- UI-06 Figma (codex / gpt-6.2-sol / high): was `failed` on the usage limit. Resumed in its own thread (same task).
- UI-A2Q Advisor (codex / gpt-6.2-astra / reasoningEffort high, echoed by delegate_task): NEW session `delegate-task:9669efb8…`, role research, for the 5 short questions in `.local/ui-program/advisor/ui-a2-questions.md`. Answers go to `ui-a2.md`. The old long UI-A2 threads (`359031f3…`, `35110f7c…`) were not resumed; they are CANCELLED (superseded).

2026-12-12: **UI-QB9b FAIL** on `a7df6c5`, codex / gpt-6.2-sol / high, a QA thread separate from the implementers. Report: `.local/ui-program/qa/ui-qb9b/report.md`.

- Findings: QA-UIB9B-1 Medium (pending export admission does not hold the editor guard), -2 Medium (Renders dialog and receipt show raw bidi controls), -3 Low (top bar wraps at 390 px), -4 Low (notification links do a full reload and lose visit history), -5 Info (overview SSE opened by inspection), -6 Low (shortcut list `scrollable-region-focusable`), -7 Low (ruler near-edge label clips at 390), -8 Info (unknown well-formed demo IDs return 200; carry-over), -9 Info (editor has no h1), -10 Info (stale offline wording in the docs).
- Checks: 388/388 web tests; typecheck, eslint, architecture, check:api-client and the non-web build all exit 0; web build passed on retry; 2/2 route Playwright tests; 175 axe scans.
- Not run: Docker-backed e2e (graduation-demo, caption journey, walking-skeleton), full ci, supply-chain, Firefox/WebKit, screen reader.

UI-B9c remediation dispatched: codex / gpt-6.2-sol / reasoningEffort high (echoed), new session `delegate-task:f9bd52d0…`. Worktree `.t3/worktrees/yourEditor/b9c-remediation`, branch `ui/b9c-remediation` from `a7df6c5`. Contract: `.local/ui-program/contracts/ui-b9c.md`.

- Fixes -1, -2, -3, -4, -6, -7 and -9.
- Documents -5, -8 and -10.
- This is the first remediation round for these findings.

Active subagents: UI-06, UI-A2Q and UI-B9c (3, at the cap).

2026-12-12:

- **UI-06 Figma COMPLETED by the implementer.** It added 9 Arabic RTL frames, so groups A–J all have an Arabic representative, plus a 16-variant switcher with 15 placements. Report: `.local/ui-program/figma/ui-06-report.md`. Awaiting QA.
- **UI-Q06 dispatched:** codex / gpt-6.2-sol / reasoningEffort high (echoed), new session `delegate-task:a1edcb17…`, read-only on Figma. It is not the UI-06 thread.
- **UI-A2Q Advisor COMPLETED** (codex / gpt-6.2-astra / high). It answered the 5 questions briefly: proxy.ts rewrite; in-place switch plus Router Cache invalidation; one `[locale]` root plus a redirect of direct prefixes; `private, no-store` plus Vary on all page responses; LTR time axis guards. Answers are in `.local/ui-program/advisor/ui-a2.md`.
- **ADR-009 written by the orchestrator** and committed `efa014d` on `feat/ui-product-experience` (local only), status Proposed. It gets a QA re-check in UI-QL1.
- **UI-L1 contract** written: `.local/ui-program/contracts/ui-l1.md`. It will be dispatched after UI-B9c merges, because it moves the route tree and would conflict with B9c's route-file edits.
- Active subagents: UI-B9c and UI-Q06 (2).

2026-12-12:

- **UI-Q06 FAIL** (codex / gpt-6.2-sol / high, read-only, separate from UI-06). Report: `.local/ui-program/qa/ui-q06/report.md`.
- Findings:
  - QA-UI06-1 Medium: Grid/List selection is inverted in B/44 and C/25.
  - QA-UI06-2 Medium: B/43 Back and Open editor arrows are not mirrored.
  - QA-UI06-3 Medium: status badge glyph overlaps the Arabic label by 1–2 px.
  - QA-UI06-4 Low: one ledger ID is superseded; scrubber coordinate wording.
- Passed: 9 frames, 179 Arabic TEXT layers in Noto Sans Arabic, 201 library instances, A–J coverage, the 16-variant switcher and 15 placements, prototype reactions, contrast (lowest in-scope 5.46:1), targets of at least 24 px, and the editor time axis LTR.
- Not verified: Focus and Unsaved-edits paths in Present.
- **UI-06R dispatched** (round 1): codex / gpt-6.2-sol / reasoningEffort high (echoed), new session `delegate-task:690128f7…`.
- Active subagents: UI-B9c and UI-06R (2).

2026-12-12:

- **UI-06R IMPLEMENTED.** All 4 fixes were applied, with 8 screenshots reviewed. The UI-06R section is in `.local/ui-program/figma/ui-06-report.md`.
- **UI-Q06R dispatched** (QA re-check): codex / gpt-6.2-sol / reasoningEffort high (echoed), new session `delegate-task:ba6a5297…`, read-only on Figma.
- Active subagents: UI-B9c and UI-Q06R (2).

2026-12-12:

- **UI-B9c IMPLEMENTED** (codex / gpt-6.2-sol / high): commits `fc7d37f` and `bba88d9`. The implementer reports 394 tests and 112 axe scans with 0 violations. Report: `.local/ui-program/evidence/ui-b9c/report.md`.
- **Orchestrator merged it as `d670b01`** on `feat/ui-product-experience` (local only), on top of `efa014d`. The merge was clean. After `next typegen`: typecheck exit 0, web tests 394/394, eslint exit 0.
- **UI-QB9c dispatched** (QA re-check): codex / gpt-6.2-sol / reasoningEffort high (echoed), new session `delegate-task:c9d29717…`. It is separate from the B9c thread. It also reviews `bba88d9`, which went beyond the contract.
- **UI-L1 dispatched:** codex / gpt-6.2-sol / reasoningEffort high (echoed), new session `delegate-task:4f74163d…`. Worktree `.t3/worktrees/yourEditor/l1-locale`, branch `ui/l1-locale` from `d670b01`. Contract: `.local/ui-program/contracts/ui-l1.md`. It runs in parallel with QB9c; any B9c remediation will be merged across the route move.
- Active subagents: UI-Q06R, UI-QB9c and UI-L1 (3, at the cap).

2026-12-12:

- **UI-Q06R PASS_WITH_FINDINGS** (codex / gpt-6.2-sol / high, read-only). Report: `.local/ui-program/qa/ui-q06r/report.md`.
- QA-UI06-1 through -4 are all fixed, the 9-frame inventory is unchanged, and the B/43 change is confined to its 2 arrows.
- New findings:
  - QA-UI06R-1 Low: the Demo variant `13:1078` of StatusBadge has the same oversized glyph.
  - QA-UI06R-2 Info: a stray `+` in the report. The orchestrator removed it (a documentation-only fix to the record); it needs a QA re-check.
- **UI-06R2 dispatched:** codex / gpt-6.2-sol / reasoningEffort **low** (echoed). Reason: a one-node mechanical fix that repeats the UI-06R slot sizing (simple-task rule). New session `delegate-task:5e3187ae…`. A short QA re-check follows.
- Active subagents: UI-QB9c, UI-L1 and UI-06R2 (3).

2026-12-12 ~01:20 UTC:

- **UI-L1 BLOCKED** (codex / gpt-6.2-sol / high) with 0 commits. Probe evidence is in `.local/ui-program/evidence/ui-l1/report.md`.
  1. The Next 16.4.1 App Router runtime overwrites a proxy-set `Vary`, so it drops `Cookie`.
  2. Per-locale `generateStaticParams` pages report `●`, not `○`.
  3. Side observations: the prefix redirect loops under `HOSTNAME=127.0.0.1`, and the Arabic 404 shell lacks lang/dir.
- **Orchestrator decision.** This is within the Owner-approved direction and was not escalated. Reasons:
  - `no-store` is the isolation control, so `Vary: Cookie` moves to the ingress requirement;
  - `●` is still static prerendering and satisfies the Owner's "no migration to dynamic" condition.
- ADR-009 was amended in `408f4cc` (local integration branch), and the contract gained a decisions section. The Owner is informed in the next report. ADR-009 stays Proposed.
- **Codex usage limit** reached again, with reset at 05:55 UTC. Three tasks are waiting for it:
  - UI-06R2 failed before making any edit;
  - UI-QB9c failed mid browser matrix, and its own next-server PIDs 368186–368188 are still up;
  - UI-L1 is waiting on the decision.
- The Opus fallback is suspended (weekly guard). The resume is scheduled for 06:00 UTC.

2026-12-12: Owner clarification. The Claude weekly guard lifts only when the **weekly** limit is above 20%. A daily or 5-hour reset does not lift it. The guard stays active.
