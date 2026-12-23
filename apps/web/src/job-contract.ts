import type { components } from "./generated/schema";
import type { JobEvent } from "@editagent/schemas";
export type InspectionJob = components["schemas"]["InspectionJobDto"];
export interface JobStatusApi {
  snapshot(projectId: string, mediaId: string, signal: AbortSignal): Promise<InspectionJob | null>;
  retry(projectId: string, mediaId: string, signal: AbortSignal): Promise<InspectionJob>;
}
export interface JobEventListener {
  event: (event: JobEvent) => void;
  /** The connection opened. Events from before it are not replayed. */
  reconcile: () => void;
  /**
   * There is no open connection, so silence says nothing about a Job. Also called on
   * subscribing before the first open. `reconcile` follows if the connection opens.
   */
  interrupted?: () => void;
}
/** One project stream can have many media consumers. No per-card network connection. */
export interface JobEventStream {
  subscribe(projectId: string, listener: JobEventListener): () => void;
}
