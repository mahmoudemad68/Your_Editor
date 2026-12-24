import { notFound } from "next/navigation";
import { demoEditorEntry } from "../../../../../../../composition/workspace-mode";
import { isUuidV7 } from "../../../../../../../contracts/identifiers";
import { LiveProjectRoute } from "../../project-route";

export const dynamic = "force-dynamic";

export default async function Page({
  params,
}: {
  params: Promise<{ projectId: string; runId: string }>;
}) {
  const { projectId, runId } = await params;
  if (!isUuidV7(projectId) || !isUuidV7(runId)) notFound();
  return (
    <LiveProjectRoute
      projectId={projectId}
      tab="runs"
      runId={runId}
      deepLink={`runs/${runId.toLowerCase()}`}
      demoEditorHref={demoEditorEntry()}
    />
  );
}
