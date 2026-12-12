import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../../../composition/workspace-mode";
import { isDemoId } from "../../../../../../../../contracts/identifiers";
import { DemoProject } from "../../../../../../../../presentation/workspace/demo-workspace";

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
      <DemoProject
        projectId={demoId}
        scenario={resolved.scenario}
        initialTab="runs"
        runId={runId}
      />
    </DemoWorkspaceClient>
  );
}
