import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../../composition/workspace-mode";
import { isDemoId } from "../../../../../../../contracts/identifiers";
import { RunPage } from "../../../../../../../presentation/runs/run-pages";

export default async function Page({
  params,
}: {
  params: Promise<{ demoId: string; runId: string }>;
}) {
  const { demoId, runId } = await params;
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved || !isDemoId(runId)) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <RunPage projectId={demoId} scenario={resolved.scenario} runId={runId} />
    </DemoWorkspaceClient>
  );
}
