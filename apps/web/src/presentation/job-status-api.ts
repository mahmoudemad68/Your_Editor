import type { DerivationJob, InspectionJob, MediaJobApi } from "../job-contract";
import { sessionClient } from "./session-client";
type Operation = "inspection-job" | "inspection/retry" | "derivation-job" | "derivation/retry";
async function request(project: string, media: string, operation: Operation, signal: AbortSignal) {
  const response = await sessionClient.authenticatedFetch(
    `/api/projects/${encodeURIComponent(project)}/media/${encodeURIComponent(media)}/${operation}`,
    { method: operation.endsWith("/retry") ? "POST" : "GET", signal },
  );
  if (!response.ok) throw new Error("The inspection request was not completed.");
  return response.json();
}
export const browserJobStatusApi: MediaJobApi = {
  async snapshot(project, media, signal): Promise<InspectionJob | null> {
    return (await request(project, media, "inspection-job", signal)).job;
  },
  retry: (project, media, signal) => request(project, media, "inspection/retry", signal),
  async derivation(project, media, signal): Promise<DerivationJob | null> {
    return (await request(project, media, "derivation-job", signal)).job;
  },
  retryDerivation: (project, media, signal) => request(project, media, "derivation/retry", signal),
};
