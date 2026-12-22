# Skill registry

Skills installed for agents working on Your AI Editor. Policy for using and installing skills is in [AGENTS.md section 3](../../../AGENTS.md#3-skills). Only the orchestrator installs skills. Since the Owner decision of 2026-12-22 it may install a candidate that passes every vetting gate in AGENTS.md §3 without asking; any other candidate needs Owner approval. Check this registry and its search log before searching again.

Install locations:

- Shared, read by Codex: `~/.agents/skills/<name>/`
- Claude Code: `~/.claude/skills/<name>` (symlink into `~/.agents/skills/` unless noted)
- Source commits for skills installed with `npx skills add`: `~/.agents/.skill-lock.json`

## graphify

| Field             | Value                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose           | Repository knowledge graph: symbol lookup, callers, dependency paths, impact analysis (`affected`)                                                                                                                                                                                                                                                                                                                          |
| Trusted source    | PyPI package `graphifyy` (CLI `graphify`), installed as a uv tool                                                                                                                                                                                                                                                                                                                                                           |
| Version           | `graphifyy 0.9.129`; skill files stamped `0.9.129`                                                                                                                                                                                                                                                                                                                                                                          |
| Paths             | CLI `~/.local/bin/graphify`; skill `~/.agents/skills/graphify/SKILL.md` (sha256 `90d19f5b…`) and a Claude-specific copy `~/.claude/skills/graphify/SKILL.md` (sha256 `1f6ebb5c…`). The copies differ in subagent-dispatch wording, the hook section (names CLAUDE.md instead of AGENTS.md), an extraction-spec line, and `references/hooks.md`.                                                                             |
| Agent hooks       | `.claude/settings.json` and `.codex/hooks.json` run `graphify hook-guard` / `hook-check` before search and read tools. They are **local-only**: untracked, with a hardcoded `/home/azureuser/.local/bin/graphify` path. Committing them would need a `PATH`-resolved `graphify` and Owner approval. Git hooks (`graphify hook install`) are **not** installed; installing them changes git config and needs Owner approval. |
| Graph             | `graphify-out/` (ignored only by an uncommitted Owner `.gitignore` change; not ignored on `main` — never commit it). Rebuilt 2026-12-10 at HEAD `6918110`: 10,290 nodes, 26,853 edges, 406 communities                                                                                                                                                                                                                      |
| Applicable tasks  | All code exploration and impact analysis, before and after every implementation batch                                                                                                                                                                                                                                                                                                                                       |
| Responsible agent | All agents query; orchestrator runs `graphify update .` after each batch                                                                                                                                                                                                                                                                                                                                                    |
| Security review   | AST-only updates make no network calls. Semantic (LLM) extraction is not configured (no Gemini/Google key). Graph respects `.gitignore`, so `.env*` and secrets stay out.                                                                                                                                                                                                                                                   |
| Last verified     | 2026-12-10 — `graphify update .` and `graphify query` ran successfully in the orchestrator thread                                                                                                                                                                                                                                                                                                                           |

## modern-web-guidance (the Modern Web UI skill)

| Field             | Value                                                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose           | Mandatory frontend/UI guidance: searches current web-platform best practices before UI code is written                                                                                                                                       |
| Trusted source    | `GoogleChrome/modern-web-guidance` (GitHub, official Google Chrome org); CLI from npm `modern-web-guidance`, repository `GoogleChrome/modern-web-guidance-src`                                                                               |
| Version           | Skill commit `583b65a74d801452949eee62242c1e432b804b1e` (skill-version `2026_12_03-43a3eefc`); CLI pinned to `modern-web-guidance@1.0.4` (npm integrity `sha512-OudeK9K1…`)                                                                  |
| Paths             | `~/.agents/skills/modern-web-guidance/` (SKILL.md sha256 `a7d4ef83…`, plus `guides/`); Claude symlink `~/.claude/skills/modern-web-guidance`                                                                                                 |
| Applicable tasks  | Any HTML, CSS or browser-side JS change in `apps/web`                                                                                                                                                                                        |
| Responsible agent | Implementation Engineer (applies); QA (checks it was applied)                                                                                                                                                                                |
| Security review   | The SKILL.md tells agents to run `npx -y modern-web-guidance@latest`, which is unpinned. Project policy overrides this to `@1.0.4`. The 1.0.4 package declares no dependencies and no install scripts. Bumping the pin needs a fresh review. |
| Last verified     | 2026-12-10 — `npx -y modern-web-guidance@1.0.4 search "accessible modal dialog"` returned results                                                                                                                                            |

## find-skills

| Field             | Value                                                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Purpose           | Discover candidate skills on skills.sh when no installed skill fits                                                                                                                                                                                                                                                      |
| Trusted source    | `vercel-labs/skills` (GitHub, official Vercel Labs)                                                                                                                                                                                                                                                                      |
| Version           | Commit `2e23a462e251c5a93cb136196e6b01be07e3e748`                                                                                                                                                                                                                                                                        |
| Paths             | `~/.agents/skills/find-skills/SKILL.md` (sha256 `c00eeea0…`); Claude symlink `~/.claude/skills/find-skills`                                                                                                                                                                                                              |
| Applicable tasks  | Capability gaps needing specialised knowledge                                                                                                                                                                                                                                                                            |
| Responsible agent | Orchestrator only (discovery and install, before each task contract); others request through the orchestrator                                                                                                                                                                                                            |
| Security review   | Discovery is read-only. Installing runs `npx skills add`, which writes to the user's skill folders; every install needs a review of the candidate's SKILL.md and every shipped file. Since 2026-12-22 a candidate passing every AGENTS.md §3 gate may be installed without asking; otherwise Owner approval is required. |
| Last verified     | 2026-12-10 — files present and loadable in Claude Code                                                                                                                                                                                                                                                                   |

## Subagent access

| Agent                   | Provider / model              | graphify                   | find-skills | modern-web-guidance                      | Verified             |
| ----------------------- | ----------------------------- | -------------------------- | ----------- | ---------------------------------------- | -------------------- |
| Technical Advisor       | codex / gpt-6-astra           | listed by runtime; CLI ran | listed      | listed                                   | 2026-12-10, INIT-07a |
| Implementation Engineer | codex / gpt-6.2-sol           | listed; CLI ran            | listed      | listed; pinned CLI search + retrieve ran | 2026-12-10, INIT-07b |
| Independent QA          | claudeAgent / claude-opus-5-5 | listed; CLI ran            | listed      | listed                                   | 2026-12-10, INIT-07c |

Evidence is in the [task ledger](task-ledger.md).

## Provider instances

Last checked 2026-12-10 with `orchestrator_capabilities`: `codex` and `claudeAgent` can run cross-provider child tasks. `claudeAgent_claude_code` was not authenticated and is not used.

## webapp-testing

| Field             | Value                                                                                                                                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose           | Playwright-driven testing of the running web app: functional flows, screenshots, console logs                                                                                                                                     |
| Trusted source    | `anthropics/skills` (official Anthropic), 228K installs                                                                                                                                                                           |
| Version           | Commit `c82f95bc9d46711013adb11f692bcd915f559ce0` (matches the reviewed commit)                                                                                                                                                   |
| Paths             | `~/.agents/skills/webapp-testing/` (SKILL.md sha256 `51b7349e…`, `scripts/with_server.py` sha256 `b0dcf491…`); Claude symlink `~/.claude/skills/webapp-testing`                                                                   |
| Applicable tasks  | Frontend QA, visual comparison, regression                                                                                                                                                                                        |
| Responsible agent | Independent QA                                                                                                                                                                                                                    |
| Security review   | Reviewed 2026-12-10. `with_server.py` starts local servers with `shell=True` from the caller's own arguments and terminates them; no network fetches. Uses Python Playwright; the repo also has `@playwright/test` in `apps/web`. |
| Last verified     | 2026-12-10 — installed with Owner approval; listed by Claude Code                                                                                                                                                                 |

## accessibility

| Field             | Value                                                                                                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose           | WCAG 2.2 audit and remediation guidance                                                                                                                                           |
| Trusted source    | `addyosmani/web-quality-skills` (Addy Osmani), MIT, 80K installs                                                                                                                  |
| Version           | Commit `afa8da942115f2961fdbfa80807ea0b232ff6c00` (matches the reviewed commit)                                                                                                   |
| Paths             | `~/.agents/skills/accessibility/` (SKILL.md sha256 `267fb2a0…`, `references/`); Claude symlink `~/.claude/skills/accessibility`                                                   |
| Applicable tasks  | Accessibility QA (WCAG 2.2 AA target) and implementation                                                                                                                          |
| Responsible agent | QA (audit), Implementer (apply)                                                                                                                                                   |
| Security review   | Reviewed 2026-12-10. Docs only, no scripts. Its testing section suggests `npm install -g @axe-core/cli`; project policy replaces that with a pinned `npx` and no global installs. |
| Last verified     | 2026-12-10 — installed with Owner approval; listed by Claude Code                                                                                                                 |

## Figma plugin (Codex)

| Field             | Value                                                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Purpose           | Editable Figma design: files, pages, variables, components and variants, Auto Layout, prototypes, design-to-code context and screenshots                                                               |
| Trusted source    | Official Figma plugin from OpenAI's curated Codex plugin catalog (`Figma, Inc.`), remote MCP `https://mcp.figma.com/mcp`                                                                               |
| Version           | Plugin 26.0.0 (`~/.codex/plugins/cache/openai-curated-remote/figma/26.0.0`)                                                                                                                            |
| Skills            | figma-use, figma-create-new-file, figma-generate-library, figma-generate-design, figma-design-to-code, figma-add-prototyping, figma-code-connect, figma-spec and others                                |
| Responsible agent | Figma design tasks on `codex` / `gpt-6.2-sol` (Owner, 2026-12-22: Figma design stays on Codex after the role swap; the Implementation Engineer role is now Opus). Not available to Claude-side agents. |
| Installer note    | Installed with the Codex runtime; not through `npx skills`. `npx skills add` with `-a '*'` also links skills into ~55 other agent folders.                                                             |
| Last verified     | See ledger task UI-00                                                                                                                                                                                  |

## Search log

Searches with `npx -y skills@1.12.1 find`, newest first. Reuse an entry for the same kind of task for 30 days instead of searching again.

| Date       | Task                                                             | Query                       | Candidates checked (installs; source repo)                                                                                                                                                                     | Decision | Reason                                                                                                                 |
| ---------- | ---------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| 2026-12-22 | QA of Dependabot GitHub Actions bumps (#55) and workflow reviews | `github actions security`   | goldenwing-360/claude-security-skills (26), dayanruben/agent-skills (21), securityfortech/hacking-skills (46), konstruktoid, agentpatterns-ai, security-talent (≤5)                                            | None     | All under 100 installs                                                                                                 |
| 2026-12-22 | QA of dependency bumps (#109 Python, #131 npm)                   | `dependency upgrade review` | equinor/fusion-skills@fusion-dependency-review (2K; repo 404 on GitHub), souliane/skills@ac-reviewing-codebase (1.2K; general codebase review), others under 300                                               | None     | Top candidate's source repo is not publicly reachable; the rest are off-topic or under 1K installs                     |
| 2026-12-22 | QA of Docker image bumps (#65)                                   | `dockerfile security`       | akin-ozer/cc-devops-skills@dockerfile-validator (921; 355 stars, individual), alirezarezvani/claude-skills@docker-development (765), briiirussell/cybersecurity-skills@container-audit (573), others off-topic | None     | All under 1K installs; existing Trivy/Syft gates in `supply-chain-security` cover image scanning                       |
| 2026-12-22 | React test fixes (#134)                                          | `react testing library`     | ulyssesc56/claude-md-best-practices-claude-code-hooks-kit (3.2K; repo 404 on GitHub), itechmeat/llm-code (1.4K; 24 stars, individual), pproenca/dot-skills (454)                                               | None     | Top candidates fail the source gate (repo unreachable or under 500 stars from an individual author); the rest under 1K |
