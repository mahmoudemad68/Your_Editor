import type { AgentRunApi, AgentRunEventListener } from "./agent-run-contract";
import { RUN_PROJECT, RUN_RENDER, RUN_TIMELINE } from "./agent-run-test-fixture";
import type { LiveTransports } from "./composition/live-capabilities";
import type { LibraryItem } from "./media-library-contract";
import type { ProjectApi, ProjectRecord } from "./project-contract";
import type { SilenceReviewApi } from "./silence-contract";

export const LIVE_MEDIA = "018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e40";

const refuse = async () => ({ ok: false as const, status: 500, message: "not used" });
const ok = <T>(data: T) => (async () => ({ ok: true as const, data })) as never;

export const liveProject = (change: Partial<ProjectRecord> = {}): ProjectRecord => ({
  id: RUN_PROJECT,
  name: "Launch",
  role: "owner",
  createdAt: "1700000000000",
  updatedAt: "1700000000000",
  ...change,
});

/** One uploaded video that was inspected, validated and prepared. */
export const readyVideo = (change: Partial<LibraryItem> = {}): LibraryItem =>
  ({
    id: LIVE_MEDIA,
    projectId: RUN_PROJECT,
    kind: "video",
    displayFilename: "clip.mp4",
    createdAt: "1700000000000",
    validationStatus: "validated",
    inspectionStatus: "completed",
    previews: { proxy: true, poster: true, sprite: true },
    ...change,
  }) as unknown as LibraryItem;

/** Silence review without a network. Every call fails unless a test replaces it. */
export const silenceTransport = (change: Partial<SilenceReviewApi> = {}): SilenceReviewApi => ({
  propose: refuse,
  history: refuse,
  apply: refuse,
  undo: refuse,
  ...change,
});

/** Agent-run event stream whose events the test sends itself. */
export function scriptedRunEvents() {
  const listeners = new Set<AgentRunEventListener>();
  return {
    listeners,
    stream: {
      subscribe(_project: string, _run: string, listener: AgentRunEventListener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
}

/** Same-origin transports without a network. Every write fails unless a test replaces it. */
export function liveTransports({
  projects,
  agentRuns,
  ...change
}: Partial<Omit<LiveTransports, "projects" | "agentRuns">> & {
  projects?: Partial<ProjectApi>;
  agentRuns?: Partial<AgentRunApi>;
} = {}): LiveTransports {
  const timeline = {
    stateSha256: "b".repeat(64),
    timeline: {
      id: RUN_TIMELINE,
      projectId: RUN_PROJECT,
      composition: {
        width: 640,
        height: 360,
        durationUs: "2000000",
        frameRate: { numerator: "30", denominator: "1" },
      },
      tracks: [
        {
          id: RUN_TIMELINE,
          clips: [
            {
              id: RUN_TIMELINE,
              sourceId: LIVE_MEDIA,
              inPoint: "0",
              outPoint: "2000000",
              timelineStartUs: "0",
            },
          ],
        },
      ],
      captionsV1: [],
    },
  };
  return {
    projects: {
      listProjects: ok([liveProject()]),
      createProject: refuse,
      renameProject: refuse,
      deleteProject: refuse,
      beginUpload: refuse,
      completeUpload: refuse,
      getMediaDetails: refuse,
      ...projects,
    },
    media: {
      listMedia: ok([]),
      getMediaPreview: ok({
        proxy: { available: true, url: "https://media.test/original.mp4" },
        poster: { available: true, url: "https://media.test/poster.jpg" },
      }),
      getSpeechSlice: refuse,
    },
    editor: {
      create: ok(timeline),
      read: ok(timeline),
      edit: refuse,
      render: refuse,
      job: ok({ jobId: RUN_RENDER, status: "Completed", attempt: 1, updatedAt: "1" }),
      cancel: refuse,
      download: ok({
        previewUrl: "https://media.test/edited.mp4",
        downloadUrl: "https://media.test/edited.mp4?download",
        expiresInSeconds: 60,
      }),
    },
    silence: silenceTransport(),
    jobs: {
      snapshot: async () => null,
      retry: async () => {
        throw new Error("not used");
      },
      derivation: async () => null,
      retryDerivation: async () => {
        throw new Error("not used");
      },
    },
    jobEvents: { subscribe: () => () => undefined },
    agentRuns: { list: refuse, read: refuse, start: refuse, cancel: refuse, ...agentRuns },
    agentRunEvents: { subscribe: () => () => undefined },
    loadAnalysis: async () => ({ ok: false, status: 404, message: "not found" }),
    ...change,
  };
}
