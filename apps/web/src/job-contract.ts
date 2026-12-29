import type { components } from "./generated/schema";
import type { JobEvent } from "@editagent/schemas";
export type InspectionJob = components["schemas"]["InspectionJobDto"];
/** The job that makes a validated video's previews and its audio for speech analysis. */
export type DerivationJob = components["schemas"]["DerivationJobDto"];
export type MediaJob = InspectionJob | DerivationJob;
export interface JobStatusApi {
  snapshot(projectId: string, mediaId: string, signal: AbortSignal): Promise<InspectionJob | null>;
  retry(projectId: string, mediaId: string, signal: AbortSignal): Promise<InspectionJob>;
}
/** Every job a source goes through before it is ready. */
export interface MediaJobApi extends JobStatusApi {
  derivation(
    projectId: string,
    mediaId: string,
    signal: AbortSignal,
  ): Promise<DerivationJob | null>;
  retryDerivation(projectId: string, mediaId: string, signal: AbortSignal): Promise<DerivationJob>;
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
