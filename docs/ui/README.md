# Product UI program

This folder records the product UI program for `apps/web`: a complete product UI, designed in Figma and implemented in the existing Next.js 16 App Router app (React 19, Tailwind v4). Features that have no backend yet run only in an isolated, clearly labelled demo workspace. The live workspace never fabricates success: where a capability is missing it shows a typed "not available" state.

## Documents

| Document                             | Purpose                                                                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| [decisions.md](decisions.md)         | Binding program decisions D1–D10 and the branching model. The Owner may override any decision.                               |
| [discovery.md](discovery.md)         | UI-01 discovery: current routes and components, backend readiness, UI inventory, route map, journeys, demo isolation, risks. |
| [architecture.md](architecture.md)   | The live/demo capability boundary as implemented: files, import rules and isolation guarantees.                              |
| [editor.md](editor.md)               | Editor workspace: component map to Figma, live and demo capabilities, keyboard shortcuts, known gaps.                        |
| [workspace.md](workspace.md)         | UI-B4 shell, public/auth, workspace/project and settings screens: Figma component map, live vs demo matrix, known gaps.      |
| [global-states.md](global-states.md) | UI-B9a system states, workspace commands, notifications, activity and demo reset.                                            |
| [delivery/](delivery/README.md)      | Academic delivery matrix, Figma-to-code traceability, backend dependencies and presentation guide.                           |

`decisions.md` and `discovery.md` are copies of the orchestrator's program records. They were normalized with Prettier (table padding and whitespace only) so the repository's `prettier --check` gate passes; the wording is unchanged.

## Route map (batch B2 skeleton)

Route groups organize layouts without changing URLs. Existing URLs are unchanged.

| URL                                                                             | Group          | State                                                                  |
| ------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------- |
| `/sign-in`, `/sign-up`                                                          | `(auth)`       | existing                                                               |
| `/`, `/projects/[projectId]`, `/projects/[projectId]/editor?media=…&timeline=…` | `(workspace)`  | existing, live                                                         |
| `/projects/new`, `/projects/[projectId]/{runs,renders,settings}`                | `(workspace)`  | placeholder, protected                                                 |
| `/projects/[projectId]/media/[mediaAssetId]`                                    | `(workspace)`  | placeholder, protected                                                 |
| `/assets`, `/fonts`, `/components`, `/brand-kits`, `/account`                   | `(workspace)`  | placeholder, protected                                                 |
| `/welcome`                                                                      | `(public)`     | placeholder, public                                                    |
| `/demo`, `/demo/projects/[demoId]/editor`                                       | `(demo)`       | demo entry and demo editor placeholder; 404 unless the demo is enabled |
| `/health`, `/ready`, `/auth/*`, `/api/projects/*`                               | route handlers | unchanged                                                              |

Placeholder pages say they are being built and show no data. Later batches fill them.

Batch B4 replaced the `/welcome`, `/projects/new`, `/projects/[projectId]/{runs,renders,settings}` and `/account` placeholders with real screens. It also added `/recovery`, `/onboarding`, `/settings` and the demo workspace routes `/demo/workspaces/[scenarioId]` and `/demo/workspaces/[scenarioId]/projects/[demoId]`. See [workspace.md](workspace.md).

## Running the demo

The demo is disabled by default. Enable it only on a local or non-production server:

```sh
EDITAGENT_DEMO_MODE=enabled pnpm --filter @editagent/web dev
```

Then open `http://localhost:3000/demo`. Only the exact value `enabled` turns the demo on; any other value, or no value, keeps every `/demo` route a 404. No query parameter, header or cookie can enable it. No compose, staging, release or infrastructure configuration sets the flag, and a test (`apps/web/src/composition/demo-mode-deployment.test.ts`) fails if one does.

Every demo page carries the banner **Demo data — simulated operations**. Demo data is synthetic and authored; nothing in the demo uploads media, calls an AI model or renders video.

## Branch-name exception (B2)

Batch B2 commits were made on `t3/b2-live-demo-architecture` instead of `ui/b2-architecture`, because `ui/b2-architecture` was held by an idle worktree. The local integration branch `feat/ui-product-experience` was created at the B2 remediation (UI-B2R) tip, pending the independent QA re-check.
