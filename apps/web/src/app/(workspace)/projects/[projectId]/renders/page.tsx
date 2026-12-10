import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { RenderWorkspace } from "../../../../../presentation/export/render-workspace";
import { ProtectedSession } from "../../../../../presentation/session-view";

export default async function RendersPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ job?: string | string[]; timeline?: string | string[] }>;
}) {
  const [{ projectId }, { job, timeline }] = await Promise.all([params, searchParams]);
  if (!isUuidV7(projectId)) notFound();
  if (job !== undefined && !isUuidV7(job)) notFound();
  if (timeline !== undefined && !isUuidV7(timeline)) notFound();
  return (
    <ProtectedSession>
      <RenderWorkspace
        key={`${projectId}:${job ?? ""}:${timeline ?? ""}`}
        {...{ projectId }}
        {...(job ? { jobId: job } : {})}
        {...(timeline ? { timelineId: timeline } : {})}
      />
    </ProtectedSession>
  );
}
