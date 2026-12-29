/**
 * The capability bundle a workspace receives. Presentation depends on these interfaces only;
 * composition decides whether the live transports or the demo adapters implement them.
 */
import type { EditorApi } from "../editor-contract";
import type { JobEventStream, MediaJobApi } from "../job-contract";
import type { MediaLibraryApi } from "../media-library-contract";
import type { ProjectApi } from "../project-contract";
import type { SilenceReviewApi } from "../silence-contract";
import type { AgentPort } from "./agent-port";
import type { AnalysisPort } from "./analysis-port";
import type { AssetsPort } from "./assets-port";
import type { CaptionsPort } from "./captions-port";
import type { ExportsPort } from "./exports-port";
import type { DemoMediaPort } from "./media-workspace-port";
import type { HistoryPort } from "./history-port";
import type { ProjectSettingsPort } from "./project-settings-port";
import type { WorkspaceMode } from "./workspace-mode";

// Existing root contracts are re-exported so new code can import every port from one place.
export type {
  ApiResult,
  ProjectApi,
  ProjectRecord,
  MediaAssetRecord,
  MediaDetails,
  RequestOptions,
} from "../project-contract";
export type { LibraryItem, MediaLibraryApi, MediaPreview } from "../media-library-contract";
export type { EditorApi, EditorTimeline, EditorRender, CaptionTrack } from "../editor-contract";
export type { InspectionJob, JobEventStream, MediaJobApi } from "../job-contract";
export type * from "./capability-outcome";
export type * from "./analysis-port";
export type * from "./agent-port";
export type * from "./history-port";
export type * from "./assets-port";
export type * from "./captions-port";
export type * from "./exports-port";
export type * from "./project-settings-port";

export interface WorkspaceCapabilities {
  /** Fixed for the lifetime of the bundle. */
  readonly mode: WorkspaceMode;
  readonly projects: ProjectApi;
  readonly media: MediaLibraryApi;
  readonly demoMedia?: DemoMediaPort;
  readonly editor: EditorApi;
  /** Creator-reviewed silence removal. Null in the demo, which has no measured silence. */
  readonly silence: SilenceReviewApi | null;
  readonly jobs: MediaJobApi;
  readonly jobEvents: JobEventStream;
  readonly analysis: AnalysisPort;
  readonly agent: AgentPort;
  readonly history: HistoryPort;
  readonly assets: AssetsPort;
  readonly captions: CaptionsPort;
  readonly exports: ExportsPort;
  readonly projectSettings: ProjectSettingsPort;
  /** Stops timers, subscriptions and pending simulated work. Idempotent. */
  dispose(): void;
}
