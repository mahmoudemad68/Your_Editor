/**
 * Workspace mode: every workspace is either live (real services) or demo (synthetic fixtures).
 * The mode is decided once per workspace on the server and is never switched by a request option.
 * Values here are plain data so they can cross the server/client boundary.
 */

/** Visible label every demo surface carries. */
export const DEMO_LABEL = "Demo data — simulated operations";

/** Namespace for any demo state persisted in browser storage. Live state never uses it. */
export const DEMO_STORAGE_PREFIX = "editagent-demo:";
export const DEMO_MEDIA_SELECTION_STATE = "media-library";

/** Where the data on a live surface comes from. */
export interface LiveProvenance {
  readonly kind: "live-service";
  readonly simulated: false;
}

/** Where the data on a demo surface comes from. Fixtures are synthetic and authored. */
export interface DemoProvenance {
  readonly kind: "synthetic-fixture";
  readonly simulated: true;
  /** Fixture identity, e.g. `podcast-en`. */
  readonly fixtureId: string;
  /** Version of the fixture content; persisted demo drafts are bound to it. */
  readonly fixtureVersion: string;
  readonly author: string;
  readonly license: string;
  /** Plain-language statement of what is simulated. */
  readonly note: string;
}

export type Provenance = LiveProvenance | DemoProvenance;

export interface LiveWorkspaceMode {
  readonly kind: "live";
  readonly provenance: LiveProvenance;
}

export interface DemoWorkspaceMode {
  readonly kind: "demo";
  readonly label: typeof DEMO_LABEL;
  readonly scenarioId: string;
  readonly provenance: DemoProvenance;
}

export type WorkspaceMode = LiveWorkspaceMode | DemoWorkspaceMode;

export const LIVE_WORKSPACE_MODE: LiveWorkspaceMode = Object.freeze({
  kind: "live",
  provenance: Object.freeze({ kind: "live-service", simulated: false }),
});

/**
 * A scenario name in its own language and script, shown next to the English title. It is kept
 * separate so presentation can isolate it with its own `lang` and direction instead of relying on
 * the bidi algorithm to order a mixed-script string.
 */
export interface NativeTitle {
  readonly text: string;
  /** BCP 47 tag of `text`. */
  readonly lang: string;
  readonly dir: "ltr" | "rtl";
}

/** Serializable description of one demo scenario for the scenario selector. */
export interface DemoScenarioSummary {
  readonly scenarioId: string;
  /** English title, in the page's language and direction. */
  readonly title: string;
  readonly nativeTitle: NativeTitle | null;
  readonly description: string;
  /** BCP 47 tags of the spoken languages in the fixture. */
  readonly languages: readonly string[];
  readonly projectId: string;
  readonly timelineId: string;
  readonly provenance: DemoProvenance;
}

export { DEMO_ID_PREFIX, isDemoId, isDemoIdentifier, type DemoId } from "./identifiers";
