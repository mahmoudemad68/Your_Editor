import type {
  AgentRunListV1Schema,
  AgentRunSchema,
  AgentStepEventSchema,
  RunMusicMood,
} from "@editagent/schemas";
import type { ApiResult } from "./project-contract";

/** Wire shapes of the agent-run API (docs/contracts/agent-runs.md). */
export type AgentRunRecord = ReturnType<typeof AgentRunSchema.parse>;
export type AgentRunPage = ReturnType<typeof AgentRunListV1Schema.parse>;
export type AgentRunEvent = ReturnType<typeof AgentStepEventSchema.parse>;

/** The platform, the length, the music and the B-roll that the creator sets. They come before the text of a request. */
export interface AgentRunTarget {
  /** ID of a platform preset. */
  readonly platform: string;
  /** Whole seconds, in integer microseconds. */
  readonly durationUs: string;
  /** The mood of the background music. Without one the video gets no music. */
  readonly musicMood?: RunMusicMood;
  /** Licensed footage over the speech. Without it the video gets none. */
  readonly broll?: true;
}

/** The whole admission body. The API refuses every other field, including a prompt. */
export interface AgentRunAdmission {
  readonly idempotencyKey: string;
  readonly source?: {
    readonly timelineId: string;
    readonly stateSha256: string;
    /** Only a run of a timeline can have one. */
    readonly target?: AgentRunTarget;
  };
}

/** Port for agent-run commands. Browser transport: presentation/agent-run-api. */
export interface AgentRunApi {
  /** Newest runs first. `before` is a run of the project; the page starts at the next older one. */
  list(
    projectId: string,
    before: string | undefined,
    signal?: AbortSignal,
  ): Promise<ApiResult<AgentRunPage>>;
  read(projectId: string, runId: string, signal?: AbortSignal): Promise<ApiResult<AgentRunRecord>>;
  start(
    projectId: string,
    admission: AgentRunAdmission,
    signal?: AbortSignal,
  ): Promise<ApiResult<AgentRunRecord>>;
  cancel(
    projectId: string,
    runId: string,
    signal?: AbortSignal,
  ): Promise<ApiResult<AgentRunRecord>>;
}

export interface AgentRunEventListener {
  /** Events arrive once each, in sequence order, across reconnects. */
  readonly event: (event: AgentRunEvent) => void;
  /** `closed` is final: access was lost or the session ended. */
  readonly connection: (state: "open" | "reconnecting" | "closed") => void;
}

/** Durable per-run event stream with catch-up from the last applied event. */
export interface AgentRunEventStream {
  subscribe(projectId: string, runId: string, listener: AgentRunEventListener): () => void;
}
