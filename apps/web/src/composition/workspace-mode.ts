import { isDemoId } from "../contracts/identifiers";
import {
  DEMO_LABEL,
  LIVE_WORKSPACE_MODE,
  type DemoScenarioSummary,
  type DemoWorkspaceMode,
  type LiveWorkspaceMode,
} from "../contracts/workspace-mode";
import { DEMO_MODE_ENV, loadDemoModeEnv, type ServerEnv } from "../infrastructure/config";
import { demoFixtureForProject, demoScenarioSummaries } from "../infrastructure/demo/scenarios";

export { DEMO_MODE_ENV, type ServerEnv } from "../infrastructure/config";

/**
 * Trusted server-side decision. Only the process environment is consulted: no request query,
 * header or cookie can enable the demo. Any value other than exactly `enabled` (unset, empty,
 * `true`, `1`, `Enabled`, `enabled ` …) keeps it disabled.
 */
export function isDemoModeEnabled(env: ServerEnv = loadDemoModeEnv()): boolean {
  return env[DEMO_MODE_ENV] === "enabled";
}

/** The live workspace mode. Live routes have no input that could select another mode. */
export function liveWorkspaceMode(): LiveWorkspaceMode {
  return LIVE_WORKSPACE_MODE;
}

/** Scenario selector entries, or null when the demo is disabled. Serializable data only. */
export function demoScenarioCatalog(
  env: ServerEnv = loadDemoModeEnv(),
): readonly DemoScenarioSummary[] | null {
  return isDemoModeEnabled(env) ? demoScenarioSummaries() : null;
}

/**
 * Demo workspace mode for a demo project route, or null (→ 404) when the demo is disabled or the
 * identifier is not a known demo project. Production UUIDv7 identities never resolve here.
 */
export function resolveDemoWorkspace(
  demoProjectId: string,
  env: ServerEnv = loadDemoModeEnv(),
): { readonly mode: DemoWorkspaceMode; readonly scenario: DemoScenarioSummary } | null {
  if (!isDemoModeEnabled(env) || !isDemoId(demoProjectId)) return null;
  const fixture = demoFixtureForProject(demoProjectId);
  if (!fixture) return null;
  const scenario = demoScenarioSummaries().find((item) => item.scenarioId === fixture.scenarioId);
  if (!scenario) return null;
  return {
    mode: {
      kind: "demo",
      label: DEMO_LABEL,
      scenarioId: fixture.scenarioId,
      provenance: fixture.provenance,
    },
    scenario,
  };
}

/**
 * Link to the first sample editor for "Explore editor demo" on live pages, or null when the demo
 * is disabled. It is a plain URL: live pages never load demo adapters.
 */
export function demoEditorEntry(env: ServerEnv = loadDemoModeEnv()): string | null {
  const first = demoScenarioCatalog(env)?.[0];
  return first ? `/demo/projects/${encodeURIComponent(first.projectId)}/editor` : null;
}

/**
 * Demo workspace for a scenario route (`/demo/workspaces/<scenarioId>`), or null (→ 404) when the
 * demo is disabled or the scenario is unknown.
 */
export function resolveDemoScenario(
  scenarioId: string,
  env: ServerEnv = loadDemoModeEnv(),
): { readonly mode: DemoWorkspaceMode; readonly scenario: DemoScenarioSummary } | null {
  if (!isDemoModeEnabled(env)) return null;
  const scenario = demoScenarioSummaries().find((item) => item.scenarioId === scenarioId);
  return scenario ? resolveDemoWorkspace(scenario.projectId, env) : null;
}
