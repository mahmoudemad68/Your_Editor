import type { parseMediaAnalysis } from "@editagent/schemas";
import type { AgentRunApi, AgentRunEventStream, AgentRunRecord } from "../agent-run-contract";
import { agentRunStatus, type AgentPort, type AgentRunView } from "../contracts/agent-port";
import type {
  AnalysisOverview,
  AnalysisPort,
  SilenceMeasurement,
  TranscriptView,
} from "../contracts/analysis-port";
import type { AssetsPort } from "../contracts/assets-port";
import type { WorkspaceCapabilities } from "../contracts/capabilities";
import {
  AVAILABLE,
  cancelled,
  fromApiResult,
  success,
  unavailable,
  unavailableCapability,
  type CapabilityAvailability,
  type CapabilityOutcome,
  type UnavailableReason,
} from "../contracts/capability-outcome";
import type { CaptionsPort } from "../contracts/captions-port";
import type { ExportsPort } from "../contracts/exports-port";
import type { HistoryPort, RunHistoryEntry } from "../contracts/history-port";
import { isDemoIdentifier } from "../contracts/identifiers";
import type { ProjectSettingsPort } from "../contracts/project-settings-port";
import { LIVE_WORKSPACE_MODE, type LiveWorkspaceMode } from "../contracts/workspace-mode";
import type { EditorApi } from "../editor-contract";
import type { JobEventStream, MediaJobApi } from "../job-contract";
import type { MediaLibraryApi } from "../media-library-contract";
import type { ApiResult, ProjectApi } from "../project-contract";
import type { SilenceReviewApi } from "../silence-contract";

/** Existing same-origin transports the live workspace is built from. */
export interface LiveTransports {
  readonly projects: ProjectApi;
  readonly media: MediaLibraryApi;
  readonly editor: EditorApi;
  readonly silence: SilenceReviewApi;
  readonly jobs: MediaJobApi;
  readonly jobEvents: JobEventStream;
  readonly agentRuns: AgentRunApi;
  readonly agentRunEvents: AgentRunEventStream;
  /** Reads `/api/projects/:p/media/:m/analysis` (existing route). */
  readonly loadAnalysis: (
    projectId: string,
    mediaAssetId: string,
    signal: AbortSignal | undefined,
  ) => Promise<ApiResult<unknown>>;
}

const noMessageParameters = Object.freeze({});

const off = (reason: UnavailableReason): CapabilityAvailability =>
  unavailableCapability(reason, reason, noMessageParameters);

/** Live result for a capability with no backend. */
function live<T>(reason: UnavailableReason): Promise<CapabilityOutcome<T>> {
  return Promise.resolve(unavailable<T>(reason, reason, noMessageParameters));
}

const DEMO_ID_REFUSAL = "DEMO_ID_REFUSAL";
const ANALYSIS_NOT_AVAILABLE = "ANALYSIS_NOT_AVAILABLE";

const ID_KEY = /^(?:id|[a-zA-Z]+Id)$/;

/**
 * True when an identifier argument is a demo identifier. Only the listed argument positions are
 * identifiers; for an object at such a position (a request body) only its `id`/`…Id` fields are.
 * Names, filenames and prompts are user text and are never inspected.
 */
function carriesDemoId(args: readonly unknown[], positions: readonly number[]): boolean {
  return positions.some((position) => {
    const arg = args[position];
    if (typeof arg === "string") return isDemoIdentifier(arg);
    if (typeof arg !== "object" || arg === null) return false;
    return Object.entries(arg).some(
      ([key, value]) => ID_KEY.test(key) && typeof value === "string" && isDemoIdentifier(value),
    );
  });
}

/** Identifier argument positions per method. Methods not listed pass through unchanged. */
export type IdentifierPositions<T> = Partial<Record<keyof T & string, readonly number[]>>;

/**
 * Wraps a transport so a demo identifier is refused locally and never reaches a production
 * route. Calls with production identities pass through unchanged.
 */
export function refuseDemoIds<T extends object>(
  api: T,
  positions: IdentifierPositions<T>,
  refusal: () => unknown,
): T {
  return new Proxy(api, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== "function") return member;
      const checked =
        typeof property === "string" ? positions[property as keyof T & string] : undefined;
      if (!checked) return member.bind(target);
      return (...args: unknown[]) =>
        carriesDemoId(args, checked)
          ? refusal()
          : (member as (...values: unknown[]) => unknown).apply(target, args);
    },
  });
}

const PROJECT_IDS: IdentifierPositions<ProjectApi> = {
  renameProject: [0],
  deleteProject: [0],
  beginUpload: [0],
  completeUpload: [0],
  getMediaDetails: [0, 1],
};
const MEDIA_IDS: IdentifierPositions<MediaLibraryApi> = {
  listMedia: [0],
  getMediaPreview: [0, 1],
  getSpeechSlice: [0, 1],
};
const EDITOR_IDS: IdentifierPositions<EditorApi> = {
  create: [0, 1],
  read: [0, 1],
  edit: [0, 1, 3],
  render: [0, 1],
  job: [0, 1],
  cancel: [0, 1],
  download: [0, 1],
};
const SILENCE_IDS: IdentifierPositions<SilenceReviewApi> = {
  propose: [0, 1, 2],
  history: [0, 1],
  apply: [0, 1, 2],
  undo: [0, 1, 2],
};
const JOB_IDS: IdentifierPositions<MediaJobApi> = {
  snapshot: [0, 1],
  retry: [0, 1],
  derivation: [0, 1],
  retryDerivation: [0, 1],
};
const JOB_EVENT_IDS: IdentifierPositions<JobEventStream> = { subscribe: [0] };
const ANALYSIS_IDS: IdentifierPositions<AnalysisPort> = {
  readOverview: [0, 1],
  requestRetry: [0, 1],
};
const CAPTION_IDS: IdentifierPositions<CaptionsPort> = {
  readTracks: [0, 1],
  proposeCorrection: [0, 1, 2],
};
const EXPORT_IDS: IdentifierPositions<ExportsPort> = {
  startRender: [0, 1],
  readRender: [0, 1],
  cancelRender: [0, 1],
  readResult: [0, 1],
  validateOutput: [0, 1],
};

const AGENT_IDS: IdentifierPositions<AgentPort> = {
  startRun: [0],
  readRun: [0, 1],
  cancelRun: [0, 1],
};
const HISTORY_IDS: IdentifierPositions<HistoryPort> = { listRuns: [0, 1] };
const AGENT_EVENT_IDS: IdentifierPositions<AgentRunEventStream> = { subscribe: [0, 1] };

const refusedResult = () =>
  Promise.resolve({ ok: false, status: 404, message: DEMO_ID_REFUSAL } as const);
const refusedOutcome = () =>
  Promise.resolve({ kind: "not-found", message: DEMO_ID_REFUSAL } as const);

function transcriptView(document: ReturnType<typeof parseMediaAnalysis>): TranscriptView {
  const section = document.sections.transcript;
  if (section.status === "failed") return { status: "failed", reason: section.failure.reason };
  if (section.status === "not_available") return { status: "not_available" };
  const regions =
    "languageSegments" in section.data && section.data.languageSegments
      ? section.data.languageSegments.map((region) => ({
          startUs: region.startUs,
          endUs: region.endUs,
          // "mixed" and "unknown" regions carry no language; keep that state instead of guessing.
          language: region.status === "dominant" ? region.language : region.status,
        }))
      : null;
  return {
    status: "completed",
    language: section.data.language,
    segments: section.data.segments.map((segment) => ({
      id: segment.id,
      startUs: segment.startUs,
      endUs: segment.endUs,
      text: segment.text,
    })),
    languageRegions: regions,
  };
}

/** The API stores the audio section only when both the audio and the speech job have ended. */
function silenceMeasurement(document: ReturnType<typeof parseMediaAnalysis>): SilenceMeasurement {
  const section = document.sections.audio;
  if (section.status === "not_available") return "pending";
  // A completed section without this field says nothing about silence.
  return section.status === "completed" && section.data.silence ? "measured" : "unavailable";
}

function liveAnalysis(transports: LiveTransports): AnalysisPort {
  return {
    availability: { readOverview: AVAILABLE, requestRetry: off("NO_WEB_ROUTE") },
    async readOverview(projectId, mediaAssetId, options) {
      const result = await transports.loadAnalysis(projectId, mediaAssetId, options?.signal);
      const outcome = fromApiResult(result, options?.signal);
      if (outcome.kind !== "success") return outcome as CapabilityOutcome<AnalysisOverview>;
      try {
        // Loaded on demand so the analysis validators are not part of every live page.
        const { parseMediaAnalysis } = await import("@editagent/schemas");
        const document = parseMediaAnalysis(outcome.data);
        if (document.mediaAssetId !== mediaAssetId)
          return { kind: "error", message: ANALYSIS_NOT_AVAILABLE, retryable: true };
        return success({
          mediaAssetId: document.mediaAssetId,
          sourceSha256: document.source.sha256,
          transcript: transcriptView(document),
          silence: silenceMeasurement(document),
          ...(document.sections.audio.status === "completed" &&
          document.sections.audio.data.waveformPeaks?.length
            ? { waveformPeaks: document.sections.audio.data.waveformPeaks }
            : {}),
          provenance: LIVE_WORKSPACE_MODE.provenance,
        });
      } catch {
        return { kind: "error", message: ANALYSIS_NOT_AVAILABLE, retryable: true };
      }
    },
    requestRetry: () => live("NO_WEB_ROUTE"),
  };
}

/** A planning stop is more specific than the run's general stop reason. */
const runStopReason = (run: AgentRunRecord): string | null =>
  ("planning" in run ? run.planning.stopReason : null) ?? run.stopReason;

/** What the run says about its own request and result. Absent facts stay absent. */
function runOutcome(run: AgentRunRecord): Pick<AgentRunView, "refusal" | "skippedStages"> {
  const { refusal, skippedStages } = "planning" in run ? run.planning : {};
  return { ...(refusal ? { refusal } : {}), ...(skippedStages ? { skippedStages } : {}) };
}

/**
 * Backend facts only. The run record carries no plan text, stage list or change summary, so those
 * stay empty; the recorded steps come from `subscribeRun`.
 */
function agentRunView(run: AgentRunRecord): AgentRunView {
  return {
    runId: run.id,
    projectId: run.projectId,
    status: agentRunStatus(run.state),
    planSummary: [],
    stages: [],
    appliedChanges: [],
    stopReason: runStopReason(run),
    ...runOutcome(run),
    provenance: LIVE_WORKSPACE_MODE.provenance,
    execution: {
      state: run.state,
      source: run.source,
      renderJobId: "planning" in run ? run.planning.renderJobId : null,
      createdAt: String(run.createdAtMs),
    },
  };
}

const TERMINAL: readonly AgentRunRecord["state"][] = ["Completed", "Failed", "Cancelled"];

/** The record holds no prompt and no cost, so the entry has neither. */
function runHistoryEntry(run: AgentRunRecord): RunHistoryEntry {
  return {
    runId: run.id,
    status: agentRunStatus(run.state),
    createdAt: String(run.createdAtMs),
    summary: "",
    stopReason: runStopReason(run),
    ...runOutcome(run),
    // The transition to a final state is the last write to a run.
    durationMs: TERMINAL.includes(run.state)
      ? Math.max(0, run.updatedAtMs - run.createdAtMs)
      : null,
    renderJobId: "planning" in run ? run.planning.renderJobId : null,
    timelineId: run.source?.timelineId ?? null,
  };
}

function mapSuccess<T, U>(
  outcome: CapabilityOutcome<T>,
  map: (data: T) => U,
): CapabilityOutcome<U> {
  return outcome.kind === "success" ? success(map(outcome.data)) : outcome;
}

/**
 * Prompt admission and approval stay unavailable: the API refuses a prompt field and its worker
 * has no planner. Runs themselves (start, read, cancel, steps) are real.
 */
function liveAgent(agentRuns: AgentRunApi, agentRunEvents: AgentRunEventStream): AgentPort {
  const run = (result: ApiResult<AgentRunRecord>, signal?: AbortSignal) =>
    mapSuccess(fromApiResult(result, signal), agentRunView);
  return {
    availability: {
      startFromPrompt: off("PLANNER_NOT_CONFIGURED"),
      startRun: AVAILABLE,
      readRun: AVAILABLE,
      cancelRun: AVAILABLE,
      approveRun: off("PLANNER_NOT_CONFIGURED"),
    },
    startFromPrompt: () => live("PLANNER_NOT_CONFIGURED"),
    startRun: async (projectId, admission, options) =>
      run(await agentRuns.start(projectId, admission, options?.signal), options?.signal),
    readRun: async (projectId, runId, options) =>
      run(await agentRuns.read(projectId, runId, options?.signal), options?.signal),
    cancelRun: async (projectId, runId, options) =>
      run(await agentRuns.cancel(projectId, runId, options?.signal), options?.signal),
    approveRun: () => live("PLANNER_NOT_CONFIGURED"),
    subscribeRun: (projectId, runId, listener) =>
      agentRunEvents.subscribe(projectId, runId, listener),
  };
}

function liveHistory({ agentRuns }: LiveTransports): HistoryPort {
  return {
    availability: {
      listRuns: AVAILABLE,
      listRenders: off("NO_BACKEND_API"),
      undoTimeline: off("NO_BACKEND_API"),
      redoTimeline: off("NO_BACKEND_API"),
    },
    listRuns: async (projectId, options) =>
      mapSuccess(
        fromApiResult(
          await agentRuns.list(projectId, options?.beforeRunId, options?.signal),
          options?.signal,
        ),
        ({ runs, hasMore }) => ({ runs: runs.map(runHistoryEntry), hasMore }),
      ),
    listPromptSummaries: () => live("DEMO_ONLY"),
    undoRunChange: () => live("DEMO_ONLY"),
    revertRun: () => live("DEMO_ONLY"),
    listRenders: () => live("NO_BACKEND_API"),
    undoTimeline: () => live("NO_BACKEND_API"),
    redoTimeline: () => live("NO_BACKEND_API"),
  };
}

const liveAssets: AssetsPort = {
  availability: { list: off("NO_BACKEND_API") },
  list: () => live("NO_BACKEND_API"),
};

const liveProjectSettings: ProjectSettingsPort = {
  availability: { read: off("NO_BACKEND_API"), update: off("NO_BACKEND_API") },
  read: () => live("NO_BACKEND_API"),
  update: () => live("NO_BACKEND_API"),
};

function liveCaptions(editor: EditorApi): CaptionsPort {
  return {
    availability: { readTracks: AVAILABLE, proposeCorrection: off("DEMO_ONLY") },
    async readTracks(projectId, timelineId, options) {
      const signal = options?.signal ?? new AbortController().signal;
      const outcome = fromApiResult(await editor.read(projectId, timelineId, signal), signal);
      return outcome.kind === "success"
        ? success(outcome.data.timeline.captionsV1 ?? [])
        : (outcome as CapabilityOutcome<never>);
    },
    proposeCorrection: () => live("DEMO_ONLY"),
  };
}

function liveExports(editor: EditorApi): ExportsPort {
  const signalOf = (signal?: AbortSignal) => signal ?? new AbortController().signal;
  return {
    availability: { startRender: AVAILABLE, validateOutput: off("NO_WEB_ROUTE") },
    async startRender(projectId, request, options) {
      const signal = signalOf(options?.signal);
      return fromApiResult(
        await editor.render(
          projectId,
          request.timelineId,
          request.stateSha256,
          request.requestId,
          signal,
        ),
        signal,
      );
    },
    async readRender(projectId, jobId, options) {
      const signal = signalOf(options?.signal);
      return fromApiResult(await editor.job(projectId, jobId, signal), signal);
    },
    async cancelRender(projectId, jobId, options) {
      const signal = signalOf(options?.signal);
      return fromApiResult(await editor.cancel(projectId, jobId, signal), signal);
    },
    async readResult(projectId, jobId, options) {
      const signal = signalOf(options?.signal);
      const outcome = fromApiResult(await editor.download(projectId, jobId, signal), signal);
      if (outcome.kind === "cancelled") return cancelled();
      return outcome.kind === "success"
        ? success({ kind: "signed-output", ...outcome.data })
        : (outcome as CapabilityOutcome<never>);
    },
    validateOutput: () => live("NO_WEB_ROUTE"),
  };
}

export interface LiveWorkspace extends WorkspaceCapabilities {
  readonly mode: LiveWorkspaceMode;
}

/**
 * The live capability bundle. Existing transports keep their behaviour for production
 * identities; every port refuses `demo_` identifiers locally. Capabilities without a backend
 * return typed `unavailable` and never fall back to demo data.
 */
export function createLiveWorkspace(transports: LiveTransports): LiveWorkspace {
  const editor = refuseDemoIds(transports.editor, EDITOR_IDS, refusedResult);
  const runEvents = refuseDemoIds(
    transports.agentRunEvents,
    AGENT_EVENT_IDS,
    () => () => undefined,
  );
  const jobRefusal = () => Promise.reject(new Error(DEMO_ID_REFUSAL));
  return {
    mode: LIVE_WORKSPACE_MODE,
    projects: refuseDemoIds(transports.projects, PROJECT_IDS, refusedResult),
    media: refuseDemoIds(transports.media, MEDIA_IDS, refusedResult),
    editor,
    silence: refuseDemoIds(transports.silence, SILENCE_IDS, refusedResult),
    jobs: refuseDemoIds(transports.jobs, JOB_IDS, jobRefusal),
    jobEvents: refuseDemoIds(transports.jobEvents, JOB_EVENT_IDS, () => () => undefined),
    analysis: refuseDemoIds(liveAnalysis(transports), ANALYSIS_IDS, refusedOutcome),
    agent: refuseDemoIds(liveAgent(transports.agentRuns, runEvents), AGENT_IDS, refusedOutcome),
    history: refuseDemoIds(liveHistory(transports), HISTORY_IDS, refusedOutcome),
    assets: liveAssets,
    captions: refuseDemoIds(liveCaptions(editor), CAPTION_IDS, refusedOutcome),
    exports: refuseDemoIds(liveExports(editor), EXPORT_IDS, refusedOutcome),
    projectSettings: liveProjectSettings,
    dispose: () => undefined,
  };
}
