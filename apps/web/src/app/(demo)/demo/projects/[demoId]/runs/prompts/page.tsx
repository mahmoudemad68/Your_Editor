import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../../composition/workspace-mode";
import { RunPage } from "../../../../../../../presentation/runs/run-pages";

export default async function Page({ params }: { params: Promise<{ demoId: string }> }) {
  const { demoId } = await params;
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <RunPage projectId={demoId} scenario={resolved.scenario} prompts />
    </DemoWorkspaceClient>
  );
}
