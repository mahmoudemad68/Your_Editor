import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../../contracts/identifiers";

export type RenderSearchParams = { job?: string | string[]; timeline?: string | string[] };

export function renderRouteParameters(projectId: string, { job, timeline }: RenderSearchParams) {
  if (!isUuidV7(projectId)) notFound();
  if (job !== undefined && !isUuidV7(job)) notFound();
  if (timeline !== undefined && !isUuidV7(timeline)) notFound();

  return {
    projectId,
    ...(job ? { renderJobId: job } : {}),
    ...(timeline ? { renderTimelineId: timeline } : {}),
  };
}
