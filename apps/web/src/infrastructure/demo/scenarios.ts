import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { DEMO_FIXTURES, type DemoFixture } from "./fixtures";

/** Serializable selector entries; contain no adapter methods. */
export function demoScenarioSummaries(): readonly DemoScenarioSummary[] {
  return DEMO_FIXTURES.map((fixture) => ({
    scenarioId: fixture.scenarioId,
    title: fixture.title,
    nativeTitle: fixture.nativeTitle,
    description: fixture.description,
    languages: fixture.languages,
    projectId: fixture.project.id,
    timelineId: fixture.timeline.timeline.id,
    provenance: fixture.provenance,
  }));
}

export function demoFixture(scenarioId: string): DemoFixture | null {
  return DEMO_FIXTURES.find((fixture) => fixture.scenarioId === scenarioId) ?? null;
}

/** Finds the scenario that owns a demo project route identifier. */
export function demoFixtureForProject(projectId: string): DemoFixture | null {
  return DEMO_FIXTURES.find((fixture) => fixture.project.id === projectId) ?? null;
}
