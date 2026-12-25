# EditAgent

A general-purpose autonomous multimodal AI video editor: upload raw footage, describe the result in natural language,
and an AI agent perceives, plans, edits, renders, critiques and refines the video using a programmable, sandboxed
multimedia toolset (FFmpeg, Remotion, Faster-Whisper, computer vision and pluggable LLM providers).

## Execution roadmap

The 24-week graduation plan is organized as an Agile/Scrum backlog in [docs/roadmap](docs/roadmap/README.md):
6 phases, 12 two-week sprints, epics, features, user stories with acceptance criteria, technical tasks, dependencies,
milestones and generated CSV exports. GitHub is the project tracker. Working agreements and the GitHub Project
runbook are in [docs/process](docs/process/README.md). The Project has not been created, and team approval of the
agreements is still pending. `docs/roadmap/export/jira-import.csv` is a legacy export and is not imported.

## Requirements

The Sprint 1 requirements baseline (US-101, US-102) lives in [docs/requirements](docs/requirements/README.md). The Supervisor approved SRS v1.0 and the MVP boundary on 2026-09-30.

## Architecture

The architecture baseline (US-103) lives in [docs/architecture](docs/architecture/README.md): module boundaries,
C4 diagrams, layer rules, the ports catalogue, and ADR-001 through ADR-008. The project team / product owner
accepted those ADRs on 2026-09-29 through PR #2.

## Prerequisites

- Node.js 22.24.0 (see `.nvmrc`). `package.json` `engines` accepts `>=22.14.0 <23` and `engine-strict` rejects anything outside that range. The pin stops a major-only selector from choosing 22.0–22.13.
- pnpm 10.33 (see `packageManager` in `package.json`). Enable it with Corepack:
  `corepack enable && corepack prepare pnpm@10.33.3 --activate`
- [uv](https://docs.astral.sh/uv/) for the Python AI worker. uv installs CPython 3.11 from `workers/ai-worker/.python-version`.
- Python 3 is already required for the roadmap validator (`python3 tools/roadmap/build_roadmap.py --check`)

TypeScript is pinned to 6.0.3 because current `typescript-eslint` does not yet accept TypeScript 7.

## Fresh clone

```bash
pnpm install
pnpm build
pnpm test
pnpm lint
pnpm typecheck
```

`pnpm build` also runs `uv sync --frozen` in `workers/ai-worker`, which creates that package's virtual environment
and installs Ruff, mypy, pytest, pytest-cov, and import-linter. Run the Python tools through the package scripts (`pnpm --filter @editagent/ai-worker test`) or from that directory with `uv run`.

`pnpm test` writes coverage reports (`coverage/lcov.info` for TypeScript, `workers/ai-worker/coverage.xml` for the AI worker) and fails if a report is missing. It does not enforce a coverage percentage.

One aggregate check:

```bash
pnpm check
```

That runs the roadmap validator, then build, lint, typecheck, and test.

## Local runtime

Docker Compose starts PostgreSQL, Redis, MinIO, the web app, the API, and the four workers. Application adapters are not implemented yet. The processes load typed configuration and stay up. Workers do not consume jobs.

```bash
docker compose up
```

The same stack, waiting until health checks pass:

```bash
make up
```

Copy `.env.example` to `.env` only when you need to override a development placeholder. `.env` is git-ignored. The placeholders are not production credentials.

| Command       | What it does                                                                 |
| ------------- | ---------------------------------------------------------------------------- |
| `make up`     | `docker compose up -d --wait`                                                |
| `make down`   | Stop the stack                                                               |
| `make logs`   | Follow logs                                                                  |
| `make test`   | `pnpm test`                                                                  |
| `make seed`   | Check Postgres and Redis, and create the development bucket if it is missing |
| `make up-gpu` | Start the stack with the NVIDIA profile for the AI worker                    |

`make up-gpu` needs the NVIDIA container runtime. The default `docker compose up` path does not. Details are in [infra/README.md](infra/README.md).

The API exits immediately when `DATABASE_URL` is missing. `DATABASE_CONNECT_TIMEOUT_MS` and `DATABASE_STATEMENT_TIMEOUT_MS` bound how long it waits for PostgreSQL; see [API behaviour while PostgreSQL is unavailable](docs/release/README.md#api-behaviour-while-postgresql-is-unavailable). The risk register and threat model are in [docs/security](docs/security/README.md).

## Commands

| Command             | What it does                                                   |
| ------------------- | -------------------------------------------------------------- |
| `pnpm install`      | Install TypeScript workspace dependencies and set up Git hooks |
| `pnpm build`        | Build every app, package, and worker                           |
| `pnpm test`         | Unit tests, architecture-rule tests, and coverage reports      |
| `pnpm lint`         | ESLint, Prettier, dependency-cruiser, Ruff, and import-linter  |
| `pnpm typecheck`    | `tsc --noEmit` and mypy                                        |
| `pnpm architecture` | dependency-cruiser and the AI worker's import-linter contracts |
| `pnpm check`        | Roadmap validator plus build, lint, typecheck, and test        |

Architecture checks read compiled workspace packages, so run `pnpm build` before `pnpm lint` on a fresh tree. `pnpm check` does that for you. The web typecheck also reads route types that `next build` writes, so build before `pnpm typecheck` as well.

Git hooks (Husky) run lint-staged on commit and Conventional Commits on the commit message. A staged TypeScript file that fails ESLint is rejected. The invalid architecture fixtures are not part of that path; `pnpm test` proves those fixtures are rejected.

## Python worker

```bash
cd workers/ai-worker
uv sync --frozen
uv run pytest  # writes coverage.xml
uv run ruff check .
uv run ruff format --check .
uv run mypy
uv run lint-imports
uv run python -m editagent_ai_worker
```

The package does not install ASR, VAD, or model libraries. Those arrive with later analysis stories.

## Repository structure

```text
apps/web                 Next.js presentation
apps/api                 NestJS API bootstrap
workers/agent-worker     Node worker scaffold
workers/media-worker     Node worker scaffold
workers/render-worker    Node worker scaffold
workers/ai-worker        Python 3.11 worker scaffold
packages/domain          Framework-free domain kernel and module boundaries
packages/schemas         JSON Schema contracts
packages/tool-sdk        Tools package marker
packages/media-core      FFmpeg adapter package marker
packages/shared          Cross-cutting utilities
infra/                   Compose stack, MinIO image, seed script
tests/architecture       Dependency-rule tests and violating fixtures
docs/architecture        Architecture baseline and ADRs
docs/security            Risk register and STRIDE threat model
docs/roadmap             Agile backlog
tools/architecture       dependency-cruiser rule set
tools/roadmap            Roadmap generator
tools/test               Node test coverage runner
```

## What this scaffold does not include

Pull requests that target `main` run the checks in [docs/process/pull-requests.md](docs/process/pull-requests.md).

Project CRUD, the web dashboard, authentication, BullMQ, database repositories, object-storage uploads, LLM providers, FFmpeg, and Remotion are later stories. Compose starts PostgreSQL, Redis, and MinIO for development. The application does not connect them yet.
