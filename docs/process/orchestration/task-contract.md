# Task contract and QA report templates

Every delegated task uses the contract below. Fill in every field; write `none` rather than leaving one out. Never put secrets in a contract.

## Task contract

```text
Task: <ID> — <title>
Role: Technical Advisor | Implementation Engineer | Independent QA and Security Auditor
Provider / model / effort: <providerInstanceId> / <model id> / high
Repository: /home/azureuser/projects/yourEditor (github.com/mahmoudemad68/Your_Editor)
Branch or worktree: <branch name, or isolation: worktree>
Base commit: <full SHA>

Read first: AGENTS.md (root). Follow it.
Graphify rule: when graphify-out/graph.json exists, use the graph (graphify def/callers/
  query/explain/affected) before your first grep, search or source read for a codebase question.

Objective: <one paragraph>
Context: <relevant product and architecture context, ADRs, contracts>
Graphify findings: <affected components from graphify query/affected; files and symbols>
Skills: <name — path — how to use it>
  Frontend tasks must include, verbatim:
    modern-web-guidance (~/.agents/skills/modern-web-guidance) is mandatory. Use the pinned CLI only:
    npx -y modern-web-guidance@1.0.4 search "<query>" --skill-version 2026_12_03-43a3eefc
    npx -y modern-web-guidance@1.0.4 retrieve "<id>"
    npx -y modern-web-guidance@1.0.4 legacy-scan <path> --json  (broad modernization scans only)
  Worktree tasks: run `graphify update .` in the worktree before the first graphify query.
  Never commit graphify-out/; stage paths explicitly (no `git add -A` / `git add .`).
Dependencies: <task IDs that must be COMPLETED first>
Allowed scope: <files, directories, components this task may change>
Prohibited: no merging, pushing to main, force-push, history rewrite, git/gh config changes,
  ruleset/variable/environment changes, deployment, weakening tests or gates,
  installing skills or new dependencies not listed here, spawning subagents,
  edits outside allowed scope. <task-specific additions>
Requirements: <implementation requirements>
Acceptance criteria: <numbered, checkable>
Required tests: <exact commands>
Deliverables: <commits on branch, files, report>
Evidence: <command output, test results, screenshots, file:line references>
Escalate when: <conditions, e.g. same failure twice, scope must grow, contract conflicts with code>
Advisor tasks only — fact-finding: do not explore the repository yourself. For each fact you need,
  delegate a bounded read-only question to the Advisor Scout via T3 delegate_task, using the Scout
  routing in AGENTS.md §1 (suspended under the temporary routing: the orchestrator runs the Scout first),
  telling it to read AGENTS.md, use graphify first, change nothing, spawn nothing, and answer with
  facts and file:line evidence only. Reason from the Scout's evidence. List the Scout questions you asked.

Report back: status, files changed, commit SHA, commands run with results,
  what was not done and why, open risks.
```

## QA report

```text
Task under review: <ID> at <commit SHA>
Reviewer: <provider instance> / <model id, per the QA role in AGENTS.md §1> / effort: configured high (not self-observable)
Verdict: PASS | PASS_WITH_FINDINGS | FAIL | BLOCKED | NOT_VERIFIED
Skills used: <names>
Graphify status: <graph present/rebuilt, node count, commands used>

Checks executed (command → result):
  ...
Checks not executed (and why):
  ...
Acceptance criteria: <each criterion → met / not met / not verified, with evidence>

Findings:
  QA-<task>-<n> | <Critical|High|Medium|Low|Info> | <component>
    Evidence: <file:line, output>
    Reproduce: <steps>
    Remediation: <recommendation>

Security assessment: <summary>
```
