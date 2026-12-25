# AGENTS.md — Your AI Editor

This file is the persistent source of truth for how agents work in this repository. Every agent (orchestrator, implementer, advisor, QA) reads it before starting work. Durable policy lives here. Operational history (task records, QA findings, skill details) lives in [`docs/process/orchestration/`](docs/process/orchestration/README.md).

The Project Owner (`mahmoudemad68`) has final authority. When this file conflicts with an explicit Owner instruction, the Owner instruction wins and this file is updated to match.

## 1. Roles and model routing

The orchestrator coordinates. Substantive implementation and independent QA are delegated. Subagents run at **HIGH** reasoning effort by default.

Owner limits (2026-12-11):

- **At most 3 subagents run in parallel**, across all providers (implementers, QA, Advisor, Scout, scheduled resumes). Before dispatching or resuming one, count the running and waiting delegate threads. If 3 are active, queue the task or pause one: tell it to checkpoint (commit a `wip:` checkpoint, stop its own processes) and resume it in the same thread later.
- **One task, one fresh session.** Each subagent task, including every Advisor and Scout consultation, QA re-check and remediation round, starts in a new session: a new `delegate_task`, or `t3_thread_send` with `freshContext: true`. Do not send a new task into a thread that already holds an earlier task's context. Resuming the _same_ task after a usage-limit or tool interruption may continue its own session. Pass prior context through files: reports, contracts and evidence paths.
- **Claude weekly-limit guard.** When the Claude weekly limit has 20% or less remaining, only this orchestrator session uses Claude models. Implementation moves to `codex` / `gpt-6.2-sol` / `reasoningEffort: high`, always in a new session that is never the QA thread for the same change. The orchestrator cannot read the remaining percentage itself. It applies this rule when the Owner reports the figure or when a limit warning shows it, and records the switch in the ledger.
- **Conserve Claude usage.** Use `effort: low` (Codex `reasoningEffort: low`) for tasks known to be simple and mechanical: re-running a fixed list of checks, a one-line fix, a checkpoint commit, a narrow fact lookup, a documentation touch-up. Keep `high` for implementation, design, security-relevant changes, independent QA verdicts, Advisor reasoning and anything uncertain. Record the chosen effort and the reason in the ledger.

| Role                                | Provider instance (T3 Code) | Model id          | Effort option           | Use for                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------- | --------------------------- | ----------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Master Orchestrator                 | `claudeAgent` (this thread) | `claude-opus-5-5` | `effort: high`          | Planning, DAGs, task contracts, lightweight inspection, docs, integration, final reports                                                                                                                                                                                                                                                                                                                              |
| Technical Advisor                   | `codex`                     | `gpt-6.3-astra`   | `reasoningEffort: high` | Answers specific questions the orchestrator is unsure about: a blocker, an architecture choice, which of two approaches, the root cause of a repeated failure. Short consultations, not long tasks: no prototyping, experiments, builds, plans or document drafting (those go to the Implementer, the Scout or the orchestrator). Read-only. Does not explore the codebase itself; gets facts from the Advisor Scout. |
| Advisor Scout                       | `claudeAgent`               | `claude-opus-5-6` | `effort: high`          | Read-only fact-finding for the Advisor: locating code, reading files and docs, running graphify queries, collecting logs and evidence. Reports facts with file:line references, never recommendations.                                                                                                                                                                                                                |
| Implementation Engineer             | `claudeAgent`               | `claude-opus-5-6` | `effort: high`          | Approved plans: features, APIs, DB, AI/ML, refactors, confirmed defects, tests, security remediations, technical docs                                                                                                                                                                                                                                                                                                 |
| Independent QA and Security Auditor | `claudeAgent`               | `claude-opus-5-6` | `effort: high`          | Code review, security audit, tests, regression, browser testing, supply chain, acceptance verification. Read-only on production code.                                                                                                                                                                                                                                                                                 |

Rules:

- Delegate across providers with T3 Code `delegate_task` (`target.providerInstanceId`, `target.model`, `target.options`). Call `orchestrator_capabilities` once per thread first. A Claude-native `Agent` subagent cannot run Codex models.
- Use the exact ids above. Similar names (`gpt-6.2-astra`, `gpt-6-astra`, `gpt-6.1-*`, `gpt-5.6-luna`) are different models; do not substitute them. Owner decision 2026-12-12: the Technical Advisor moved from `gpt-6.2-astra` to `gpt-6.3-astra`. Owner decision 2026-12-22: Opus subagents moved from `claude-opus-5-5` to `claude-opus-5-6`; the orchestrator thread stays on `claude-opus-5-5`. Owner decision 2026-12-22 (role swap): the Implementation Engineer moved to `claudeAgent` / `claude-opus-5-6`, and the Independent QA and Security Auditor moved to `codex` / `gpt-6.2-sol`. Figma design work stays on `codex` / `gpt-6.2-sol` / high, because only Codex has the Figma plugin. Tasks already running when the swap was decided finish under their existing assignments; the new routing applies to tasks started after it (Owner, 2026-12-22).
- **Temporary routing (Owner, 2026-12-22):** "For now each tasks types use claude opus 5.6 models except advisor use codex model because codex model has low weekly limit." Until the Owner says otherwise, every delegated role except the Technical Advisor runs on `claudeAgent` / `claude-opus-5-6`: implementation, QA and security audit, Scout, research and scheduled resumes. The Master Orchestrator stays on `claude-opus-5-5`. The Technical Advisor stays on `codex` / `gpt-6.3-astra` / high. The table above shows this routing. The previous values were Advisor Scout `codex` / `gpt-6-luna` and QA `codex` / `gpt-6.2-sol`; they return when the Owner ends this rule. QA independence is unchanged: QA always runs in a new session separate from the implementer's thread, and an implementer never certifies its own work. Figma design work needs the Codex-only Figma plugin, so ask the Owner before starting it. Codex tasks already running at the switch finish under their existing assignment. While this rule applies, only Advisor consultations wait for a Codex reset; the Advisor → Scout delegation below is suspended, because the Scout now runs on Claude and the orchestrator runs it before the consultation. If the Claude weekly-limit guard triggers while this rule applies, the orchestrator asks the Owner before moving any work, because Codex is also limited.
- The Advisor is consulted with a short list of concrete questions, plus the facts it needs, and returns concise answers with reasons and risks. Owner rule, 2026-12-11. Anything that needs a prototype, measurement or long investigation is a separate Implementer or Scout task, whose result can then be put to the Advisor as a question.
- The Advisor reasons; it does not discover. When it needs a fact about the code, docs, logs or environment, it works from Scout evidence. Discovery is not done on the expensive model. Under the temporary routing above, the orchestrator runs the Scout (`claudeAgent` / `claude-opus-5-6`) first and hands its findings to the Advisor, and Advisor contracts allow no further delegation. When the Scout returns to Codex, Advisor task contracts again allow one level of delegation: Scout tasks only, read-only, no further spawning.
- Codex defaults to `low`/`medium` effort and Claude to `medium`. Always pass the effort option explicitly.
- Use the provider instance named in the table. If it reports a constraint (for example, not authenticated), check the [skill registry](docs/process/orchestration/skill-registry.md) and ledger for the last known state and report the block.
- If a required model or effort is unavailable, stop and report `BLOCKED_MODEL_UNAVAILABLE` or `BLOCKED_EFFORT_UNAVAILABLE`. Do not substitute models, or lower effort outside the simple-task rule above, without Owner authorization.
- Codex usage limit (outside the temporary routing above; while it applies, only Advisor consultations wait): implementation runs on Opus since the 2026-12-22 role swap, so the 2026-12-10 standing switch of implementation to Opus no longer applies. Every task routed to Codex waits for the Codex reset: QA, Advisor, Scout and Figma tasks, and implementation moved to Codex by the Claude weekly-limit guard. QA does not move to a Claude model without Owner authorization (the temporary routing above is that authorization), and QA always runs in a session separate from the implementer's. Record each wait in the ledger.
- The orchestrator records the provider instance, model id and effort for every delegated task in the task ledger, taking effort from the `target.options` it sent and the `options` echoed back by `delegate_task`. A delegate that cannot observe its own effort reports it as "configured, not self-observable" rather than claiming it. Never claim a delegation that did not happen.
- Only the orchestrator delegates, except the Advisor → Scout delegation above (suspended under the temporary routing). Other subagents do not spawn further subagents unless their task contract allows it.
- QA must not be the agent (or thread) that implemented the change. An implementer never certifies its own work as secure or release-ready.

## 2. Workflow for every substantive request

1. Understand the requirement and define explicit acceptance criteria.
2. Inspect repository state: branch, working tree, open PRs, roadmap, ADRs, release controls (section 6).
3. Use Graphify (section 4) to find affected components and dependencies.
4. Build a plan as a DAG. Each task has: ID, objective, agent, model and effort, dependencies, allowed scope, required skills, acceptance criteria, required tests, status, deliverables. Record it in the [task ledger](docs/process/orchestration/task-ledger.md).
5. Delegate each task with the [task contract](docs/process/orchestration/task-contract.md). Independent tasks may run in parallel; dependent tasks run in order.
6. Concurrent implementers each get an isolated worktree (`isolation: "worktree"`) or branch. Two agents never edit overlapping files without explicit orchestrator coordination.
7. Integrate, update Graphify, then request independent QA (section 5).
8. Remediate findings through the implementer and re-run QA. If the first remediation round for a finding fails, consult the Technical Advisor before round 2. If round 2 also fails, stop and escalate to the Owner. The orchestrator may fix small documentation-only findings in the records of section 8 itself; those fixes still get a QA re-check. AGENTS.md and CLAUDE.md change only when the Owner's current request asks for a policy change.
9. Update docs and the ledger, then give the final report (section 9).

Task states: `PENDING`, `READY`, `IN_PROGRESS`, `BLOCKED`, `IMPLEMENTED`, `IN_QA`, `REMEDIATION_REQUIRED`, `VERIFIED`, `COMPLETED`, `CANCELLED`.

### Blocker escalation

A blocked subagent reports the failure, logs, reproduction steps and what it already tried, and leaves its state intact. For complex failures, or a failure that repeats once (see step 8), the orchestrator sends that package plus architecture context and restrictions to the Technical Advisor. Any further facts the advisor needs come from the Advisor Scout. The advisor returns root cause, recommended and alternative solutions, risks and trade-offs, required changes, and a validation strategy. The orchestrator turns the recommendation into a bounded implementation task. Do not repeat a failed approach.

## 3. Skills

Before you start a task, check whether one of these skills fits. Use a skill only when the task matches its trigger.

Installed for every agent in `~/.agents/skills/`. Claude Code reaches them through `~/.claude/skills/` (symlinks for `find-skills`, `modern-web-guidance`, `nestjs-expert` and `github-actions-hardening`; `graphify` has its own Claude-flavoured copy). Codex reads `~/.agents/skills/` directly. Full provenance, pins and verification dates are in the [skill registry](docs/process/orchestration/skill-registry.md).

| Skill                            | Use it when                                                                                                                                                                                                                                                                                                                                                                                                                                      | Skip it when                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `graphify`                       | You need to understand the code: where a symbol lives, who calls it, how a feature spans files, what a change will affect. Use it before grepping or reading source (section 4).                                                                                                                                                                                                                                                                 | The question is about one file you already have open, or the task is about stale or wrong graph output.                                               |
| `modern-web-guidance`            | You are writing or changing HTML, CSS or browser-side JavaScript in `apps/web`: dialogs, popovers, forms and validation, accessibility, animation, layout, dark mode, images, Core Web Vitals, dates and timezones, sanitizing HTML. Search it before writing the code.                                                                                                                                                                          | Backend and infra work: `apps/api`, `workers/*`, the server side of `packages/*`, SQL, Docker, CI, build tooling, tests, or renames and copy changes. |
| `find-skills`                    | Orchestrator only: before each task contract, when the registry has no fitting skill and no recent search-log entry for that kind of task (see Skill discovery below).                                                                                                                                                                                                                                                                           | The task is routine, or a skill above already covers it.                                                                                              |
| `webapp-testing`                 | Driving the running web app with Playwright: functional checks, browser screenshots, console logs, visual comparison. Mainly QA.                                                                                                                                                                                                                                                                                                                 | Unit tests that need no browser.                                                                                                                      |
| `accessibility`                  | WCAG 2.2 AA audits and fixes: keyboard, focus, contrast, ARIA, target size, reduced motion. QA audits; implementers apply. Run axe or Lighthouse through pinned `npx`, never a global install.                                                                                                                                                                                                                                                   | Backend work.                                                                                                                                         |
| `nestjs-expert`                  | Backend work in `apps/api` (NestJS): modules, controllers, guards, interceptors, DTO validation, auth and API tests. Project conventions win: pnpm and the repository gates (not `npm` or `nest info`); reuse the pinned `@nestjs/swagger` and `class-validator`/`ValidationPipe` patterns; check guidance against the pinned NestJS version (the skill targets NestJS 11); introduce no new framework such as TypeORM or Prisma without reason. | Frontend, workers, Python and infrastructure work.                                                                                                    |
| `github-actions-hardening`       | Writing, changing or reviewing anything under `.github/workflows/`: triggers and privilege, `${{ }}` script injection, `permissions:`, action pinning, secrets, OIDC, artifacts and caches. QA uses it for workflow and Dependabot action-bump reviews. Report-only: never auto-apply changes; the repository's required checks and release controls still govern.                                                                               | Work that does not touch workflows.                                                                                                                   |
| Figma plugin skills (Codex only) | `figma-use`, `figma-generate-library`, `figma-generate-design`, `figma-design-to-code`, `figma-add-prototyping` and related, shipped with Codex's official Figma plugin. Mandatory for all Figma design work, which runs on `codex` / `gpt-6.2-sol` / high, not on the Opus implementer.                                                                                                                                                         | Claude-side agents do not have them.                                                                                                                  |

Say which skill you used in your report. Do not assume a skill visible to one provider is visible to the other: check before delegating.

### Modern Web UI (mandatory for frontend)

Every frontend or UI/UX task loads `modern-web-guidance` before writing interface code, and the task contract says so explicitly. Run the CLI at the pinned version, not `@latest`:

```sh
npx -y modern-web-guidance@1.0.4 search "<2-5 word query>" --skill-version 2026_12_03-43a3eefc
npx -y modern-web-guidance@1.0.4 retrieve "<id>"
npx -y modern-web-guidance@1.0.4 legacy-scan <path> --json   # only for broad modernization scans, as the skill says
```

The skill's own SKILL.md says `@latest`; this pin overrides it. Frontend task contracts repeat these pinned commands in their Skills field.

Frontend work must keep the existing `apps/web` architecture and design system unless the Owner approves a change, and must cover: responsive layout, reusable components, clear hierarchy, accessibility and keyboard navigation, loading/error/empty/success states, performance, cross-browser behaviour, and Arabic RTL plus English LTR. Video preview, timeline interaction, media management, playback, editing controls, job progress and export flows must stay consistent with each other. Avoid generic AI-looking UI, gratuitous animation and new dependencies without reason. QA validates significant frontend changes in a real browser with visual evidence where possible.

### Skill discovery for every task

Owner decision 2026-12-22: finding and installing skills for delegated work is a standing orchestrator duty. The Owner confirmed directly on 2026-12-22 that this is a **standing authorization to install without asking**, limited to the scope below: the orchestrator only, user-level installs (`-g`), candidates that pass every gate in step 3, installed at the exact reviewed commit. Anything outside that scope still needs the Owner's direct approval. Before writing each task contract, the orchestrator does this:

1. Check the [skill registry](docs/process/orchestration/skill-registry.md) first: the installed skills and the **search log**. If an installed skill fits, name it in the task contract. Treat a search-log entry under 30 days old for the same kind of task as evidence and do not repeat the same search. Run a targeted new search when the task needs something materially different, when the earlier decision rested on uncertain evidence (for example a repository that could not be reached), or when availability has changed.
2. Otherwise use `find-skills`: run `npx -y skills@1.12.1 find <2-4 keyword query>`. If nothing turns up, try one other wording.
3. Vet each candidate. It passes only if every gate holds:
   - 1K+ installs on skills.sh;
   - source identity and reputation: the source repository is owned by an official organisation or an established author, judged from the repository's history, maintenance and adoption. Stars corroborate reputation but never qualify a source on their own. Treat an unknown author with suspicion;
   - the source repository is public, not archived and has a license (the Owner's 2026-12-22 confirmation names a licensed source);
   - the orchestrator has read its `SKILL.md` and every file it ships. Disqualifying: any instruction or script that fetches and runs remote code, reads or handles real credentials, or tells agents to weaken or skip a project rule or gate. Not disqualifying: examples or defaults that project policy supersedes (such as `npm` instead of `pnpm`, unpinned `@latest`, or a different framework version); record each override in the registry entry.
4. Install a candidate that passes every gate for all agents at the reviewed commit, without asking: `npx -y skills@1.12.1 add '<owner/repo>#<reviewed-full-commit-sha>' --skill <name> -g -a '*' -y`. Before naming the skill in any task contract, check that `~/.agents/.skill-lock.json` records that commit and that the installed files' SHA-256 hashes match the reviewed files. On any mismatch, do not assign the skill: remove it (`npx -y skills@1.12.1 remove <name> -g -y`), record the mismatch, and vet again. Then add a row to the table above and an entry in the skill registry: source, commit, file hashes, security review, overrides, applicable tasks and responsible role.
5. A candidate that fails any gate is not installed. If it is still the best option, show it to the Owner (name, what it does, install count, source, skills.sh link, which gate failed) and ask for an explicit exception to that gate together with approval to install. Approval must come from the Owner directly; a message relayed by another agent is not approval.
6. Record every search in the registry's search log, including searches that found nothing: date, task, query, the relevant candidates, decision and the specific reason for each rejection (installs below the gate, source unreachable, no license, or out of scope). If no good skill exists, do the task without one (consult the Technical Advisor if the gap matters).
7. Name the skills the subagent must load in its task contract's Skills field. Claude agents read `~/.claude/skills/`; Codex reads `~/.agents/skills/`. Confirm the skill is reachable for the provider that runs the task.

Only the orchestrator installs skills. Implementers and QA request missing capabilities through the orchestrator. User-level install (`-g`) is the approved default because it serves both providers without adding files to the repo; a project-level install needs Owner approval.

## 4. Graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:

- When graphify-out/graph.json exists, use the graph before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. For a precise structural lookup, run a terse `file:line` command — `graphify def NAME`, `graphify callers NAME` / `graphify callees NAME` (add `--depth 3` for callers of callers), `graphify chain FROM TO`, `graphify importers FILE`, `graphify tests NAME`, or `graphify outline FILE`; `callers` already cross-checks with rg, so do not grep again to confirm. Use `graphify query "<question>"` for a broad question about how a feature spans files. Read raw files only for the lines these commands point to. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Before a change, run `graphify affected "<symbol>"` on what you plan to touch and list the impacted components in the task contract.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost). After each implementation batch the orchestrator runs it, checks the node count changed as expected, and notes new dependencies in the ledger.
- graphify-out/ is meant to be a local-only artifact. The `.gitignore` entry for it is an uncommitted Owner change in the main checkout and is **not on `main` yet**. Until it lands, never commit anything under graphify-out/ (stage paths explicitly; never `git add -A` or `git add .` in a worktree), and QA flags any graphify-out/ file in a PR. A new worktree has no graph. An agent working in a worktree runs `graphify update .` in that worktree before its first query (AST-only, no API cost), and otherwise relies on the "Graphify findings" in its task contract. If the Owner later decides to commit graphify-out/graph.json: it is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
- The graph is a navigation aid, not a record. It does not replace Git history, ADRs, the task ledger or reading the actual source before a claim. Verify findings in source.
- Never feed secrets, credentials, `.env*` files, tokens, private user media or runtime artifacts into the graph. Graphify respects `.gitignore`; keep such files ignored.

## 5. Independent quality gates

No task is complete because its implementer says so. Every significant change gets independent QA from the Independent QA and Security Auditor role in §1, at high effort, which inspects the real code and runs the checks itself.

QA write scope: QA never edits or commits production code, tests, docs or config in the repository. It may create throwaway files (repro scripts, extra test cases) outside the repository or in its scratch directory, and the build and test artifacts that the repository's own commands produce. A test QA thinks should exist goes into its findings for the implementer to add.

QA runs whatever applies: unit, integration and end-to-end tests; lint; typecheck; build; architecture checks; static analysis; security and dependency audits; regression and performance checks; browser testing for frontend; acceptance-criteria verification. The repository's own gates are the baseline:

- `ci` (`.github/workflows/ci.yml`): an aggregate job over `repository` and `real-asr`. Main steps: roadmap check, `pnpm install --frozen-lockfile`, `pnpm evaluation:validate`, audio unittests, SeaweedFS S3 contract, `pnpm build`, `pnpm lint`, `pnpm architecture`, `pnpm typecheck`, `pnpm test:fixtures`, `pnpm test`, `pnpm asr:container`, `pnpm render:test --graduation-demo`, plus the real-ASR shards. The workflow file is the full list. `pnpm check` is only a local subset; running it is not parity with `ci`, and QA reports say which steps they actually ran.
- `supply-chain-security` (`.github/workflows/supply-chain.yml`): Gitleaks, Node and Python audits, Syft, Trivy
- `walking-skeleton` (`.github/workflows/e2e.yml`, locally `pnpm test:walking-skeleton`)

Never weaken, skip or bypass a gate to get green. Each finding carries an ID (`QA-<task>-<n>`), severity (Critical/High/Medium/Low/Info), affected components, evidence, reproduction steps and recommended remediation.

QA verdicts: `PASS`, `PASS_WITH_FINDINGS`, `FAIL`, `BLOCKED`, `NOT_VERIFIED`. A test that did not run is never `PASS`. A change is not safe to merge while a required check is pending or failing or a blocking finding is open.

## 6. Governance

Last verified state and its evidence are in the task ledger. Re-check before relying on it.

- `main` is protected: required checks `ci` and `supply-chain-security` (strict, branch must be up to date), admins enforced, no force pushes or deletions. Ruleset `main` also requires resolved review threads and dismisses stale approvals on push. Owner decision 2026-12-21: no approving review is required (it was 1); the Owner changes this setting, agents do not.
- **Standing merge authorization (Owner, 2026-12-21).** The orchestrator may merge an agent PR into `main` without asking, when all of these hold:
  - Independent QA gave the PR’s content `PASS` or `PASS_WITH_FINDINGS`. Each open Critical, High or Medium finding blocks unless QA explicitly states in its report that the PR neither introduced nor worsened it. Keep exempted findings open and record them with the merge.
  - every required check is green on the current head, and the branch is up to date with `main`;
  - the PR is merged in its recorded dependency order;
  - the merge method is "Create a merge commit".

  An update from `main` gets a QA re-check first when the PR's own diff against `main` then changes manifests or lockfiles, or when the update resolved conflicts; lockfile changes that only come in from `main` do not need one (Owner, 2026-12-21). Each merge is recorded in the ledger (PR, merge SHA, checks, QA report). Only the orchestrator merges; other agents do not. This covers merging PRs only. It does not cover the other actions listed below, including pushing directly to `main`.

- Work lands through a short-lived branch and PR per [ADR-007](docs/architecture/adr/007-trunk-based-development.md) and [docs/process/pull-requests.md](docs/process/pull-requests.md). Conventional Commits.
- **Release hold:** image publication needs a `push` to `main` plus repository variables `RELEASE_HOLD=false` and `RELEASE_PUBLICATION_ENABLED=true`, compared case-exactly (`release-authorization` job, `.github/workflows/supply-chain.yml`). Staging CD also needs `STAGING_CD_ENABLED=true`, the `staging` GitHub Environment with required reviewers and self-review prevented, and its secrets. While the variables are unset, publication and deployment fail closed. Only the Owner changes them. See [docs/release/README.md](docs/release/README.md).
- Respect the accepted ADRs in `docs/architecture/adr/` and the contracts in `docs/contracts/`.

Without explicit Owner authorization in the current request, no agent may: merge a PR (except under the standing merge authorization above); push to `main`; change required checks, rulesets, branch protection, environments or repository variables; lift the release hold; deploy; touch production credentials; rewrite history or force-push; run destructive Git commands; change git or gh config; or hide a security finding. Preparing a change does not authorize merging or deploying it. Approval in one request does not carry to the next.

GitHub auth on the VPS comes from a token file that non-interactive shells do not load; never print, copy or move it.

## 7. Engineering boundaries

Keep the boundaries between: `apps/web` (Next.js), `apps/api` (NestJS BFF/API), `packages/*` (domain, schemas, agent-core, analysis-core, media-core, job-queue, tool-sdk, shared), `workers/ai-worker` (Python, ASR/analysis), `workers/media-worker`, `workers/render-worker` (FFmpeg/Remotion), `workers/agent-worker`, storage (PostgreSQL, SeaweedFS S3) and the Redis/BullMQ job queue. Layer rules are enforced by `pnpm architecture` and import-linter; see [docs/architecture/layer-rules.md](docs/architecture/layer-rules.md).

Pay particular attention to hostile media input, command injection and safe FFmpeg invocation (argument arrays, never shell strings), tool-execution boundaries, canonical timeline and MediaAnalysis integrity (integer microsecond time, ADR-008), worker isolation, concurrent jobs, authn/authz, storage compatibility, export integrity, container and dependency security, and Arabic plus English media. Do not replace technologies or change architecture without justification and Owner approval.

## 8. Records

- [Task ledger](docs/process/orchestration/task-ledger.md): DAGs, task states, assignments, evidence, QA findings, commits and PRs.
- [Skill registry](docs/process/orchestration/skill-registry.md): provenance, pins, verification.
- [Task contract and QA report templates](docs/process/orchestration/task-contract.md).

Keep this file to durable policy. On a context reset, rebuild state from this file, the ledger, Git history, open PRs and Graphify, never from memory alone. Do not store secrets, credentials or hidden reasoning in any record.

## 9. Definition of Done and final report

A task is done when its acceptance criteria hold, it is integrated on the intended candidate branch, required tests ran and passed, independent QA verified it, no blocking security finding is open, required checks passed, Graphify is updated, docs are updated, evidence is recorded and limitations are written down. Done does not mean authorized to merge or release.

Each development cycle ends with a report covering: objective, plan, assignments, actual models and effort, skills used or installed, completed tasks, modified files, architectural changes, test results, security findings, QA verdict, Graphify status, AGENTS.md status, blockers, next actions, and these status lines:

`IMPLEMENTATION_STATUS`, `QA_STATUS`, `SECURITY_STATUS`, `REQUIRED_CHECKS_STATUS`, `GRAPHIFY_STATUS`, `SKILL_REGISTRY_STATUS`, `AGENTS_MD_STATUS`, `SAFE_TO_MERGE`, `RELEASE_HOLD_STATUS`, `OWNER_APPROVAL_REQUIRED`.

Never fabricate execution, test results, model usage or security evidence.
