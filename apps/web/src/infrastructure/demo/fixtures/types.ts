import type { AgentRunView } from "../../../contracts/agent-port";
import type { AnalysisOverview } from "../../../contracts/analysis-port";
import type { AssetSummary } from "../../../contracts/assets-port";
import type { ProjectSettingsView } from "../../../contracts/project-settings-port";
import type { DemoProvenance, NativeTitle } from "../../../contracts/workspace-mode";
import type { EditorTimeline } from "../../../editor-contract";
import type { LibraryItem } from "../../../media-library-contract";
import type { MediaDetails, ProjectRecord } from "../../../project-contract";
import type { DemoScript } from "../runtime";

/**
 * A synthetic demo scenario. Everything here is authored sample data:
 * - every identifier is `demo_`-prefixed and every hash-like value is a `demo_` token;
 * - there is no media, URL, signed link, cookie, credential or real user content;
 * - analysis confidence, spend, safety approvals and rendered output are never claimed.
 */
export interface DemoFixture {
  readonly scenarioId: string;
  readonly title: string;
  readonly nativeTitle: NativeTitle | null;
  readonly description: string;
  readonly languages: readonly string[];
  readonly provenance: DemoProvenance;
  readonly project: ProjectRecord;
  readonly media: readonly { readonly library: LibraryItem; readonly details: MediaDetails }[];
  readonly analysis: readonly AnalysisOverview[];
  readonly timeline: EditorTimeline;
  /** Known after-state for a trim/split; other edits have no prepared result. */
  readonly editedTimeline: EditorTimeline | null;
  /** Authored, sanitized plan for the scripted "Make a 45-second Reel" instruction. */
  readonly agentPlan: Pick<AgentRunView, "planSummary" | "stages" | "appliedChanges">;
  readonly settings: ProjectSettingsView;
  readonly assets: readonly AssetSummary[];
  readonly script: DemoScript;
}
