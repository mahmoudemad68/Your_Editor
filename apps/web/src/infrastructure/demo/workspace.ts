import { createDemoDatabase } from "./demo-database";
import { createSampleRunArchive } from "./run-archive";
import { createDemoMediaState } from "./media-state";
import type { WorkspaceCapabilities } from "../../contracts/capabilities";
import { DEMO_LABEL, type DemoWorkspaceMode } from "../../contracts/workspace-mode";
import { DemoActivity } from "./activity";
import { createDemoAgentAdapter } from "./agent-adapter";
import { createDemoAnalysisAdapter } from "./analysis-adapter";
import { createDemoAssetsAdapter } from "./assets-adapter";
import { createDemoCaptionsAdapter } from "./captions-adapter";
import { createDemoEditorAdapter } from "./editor-adapter";
import { createDemoExportsAdapter, DemoExportSimulator } from "./export-adapter";
import { createDemoHistoryAdapter } from "./history-adapter";
import {
  createDemoJobEventStream,
  createDemoJobStatusAdapter,
  createDemoMediaAdapter,
} from "./media-adapter";
import { createDemoProjectAdapter } from "./project-adapter";
import { createDemoProjectSettingsAdapter } from "./project-settings-adapter";
import { DemoRuntime, type DemoScript, type DemoStorage } from "./runtime";
import { DemoTimelineState } from "./timeline-state";
import { demoFixture } from "./scenarios";

export interface DemoWorkspaceOptions {
  /** Overrides the fixture script, e.g. to rehearse a failure in a test. */
  readonly script?: DemoScript;
  readonly stepMs?: number;
  readonly storage?: DemoStorage | null;
  readonly mediaIndexedDB?: IDBFactory | null;
}

export interface DemoWorkspace extends WorkspaceCapabilities {
  readonly mode: DemoWorkspaceMode;
  readonly sampleProjectId: string;
  readonly mediaReady: Promise<void>;
  /** Exposed for tests and diagnostics: zero once disposed. */
  readonly runtime: Pick<DemoRuntime, "pendingTimers" | "disposed">;
}

/**
 * Builds the complete demo capability bundle for one scenario, or null for an unknown scenario.
 * Each bundle owns its runtime; dispose() stops every timer and subscription it created.
 */
export function createDemoWorkspace(
  scenarioId: string,
  options: DemoWorkspaceOptions = {},
): DemoWorkspace | null {
  const fixture = demoFixture(scenarioId);
  if (!fixture) return null;
  const storage = options.storage ?? null;
  const runtime = new DemoRuntime({
    scenarioId,
    fixtureVersion: fixture.provenance.fixtureVersion,
    script: { ...fixture.script, ...options.script },
    ...(options.stepMs === undefined ? {} : { stepMs: options.stepMs }),
  });
  const timelines = new DemoTimelineState(fixture);
  const activity = new DemoActivity();
  const database = createDemoDatabase(runtime, storage, options.mediaIndexedDB);
  const media = createDemoMediaState(runtime, fixture, database);
  const archive = createSampleRunArchive(database, fixture);
  const jobEvents = createDemoJobEventStream(runtime);
  const exportsSimulator = new DemoExportSimulator(
    runtime,
    fixture,
    timelines,
    activity,
    jobEvents.publish,
  );
  return {
    mode: { kind: "demo", label: DEMO_LABEL, scenarioId, provenance: fixture.provenance },
    projects: createDemoProjectAdapter(runtime, fixture, media, database),
    demoMedia: media.port,
    mediaReady: media.ready,
    media: createDemoMediaAdapter(runtime, fixture, media),
    editor: createDemoEditorAdapter(runtime, fixture, timelines, exportsSimulator),
    silence: null,
    jobs: createDemoJobStatusAdapter(runtime),
    jobEvents,
    sampleProjectId: fixture.project.id,
    analysis: createDemoAnalysisAdapter(runtime, fixture, media),
    agent: createDemoAgentAdapter(runtime, fixture, timelines, activity, archive),
    history: createDemoHistoryAdapter(runtime, fixture, activity, archive, timelines),
    assets: createDemoAssetsAdapter(runtime, fixture),
    captions: createDemoCaptionsAdapter(runtime, fixture, timelines),
    exports: createDemoExportsAdapter(runtime, exportsSimulator),
    projectSettings: createDemoProjectSettingsAdapter(runtime, fixture),
    runtime,
    dispose: () => runtime.dispose(),
  };
}
