import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../../contracts/identifiers";
import { RunPage } from "../../../../../../presentation/runs/run-pages";

export default async function Page({
  params,
}: {
  params: Promise<{ projectId: string; runId: string }>;
}) {
  const { projectId, runId } = await params;
  if (!isUuidV7(projectId) || !isUuidV7(runId)) notFound();
  return <RunPage projectId={projectId.toLowerCase()} runId={runId.toLowerCase()} />;
}
