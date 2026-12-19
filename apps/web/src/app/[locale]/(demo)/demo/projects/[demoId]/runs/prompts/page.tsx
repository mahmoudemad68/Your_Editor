import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../../../composition/workspace-mode";
import { DemoProject } from "../../../../../../../../presentation/workspace/demo-workspace";

export default async function Page({ params }: { params: Promise<{ demoId: string }> }) {
  const { demoId } = await params;
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <DemoProject projectId={demoId} scenario={resolved.scenario} initialTab="runs" prompts />
    </DemoWorkspaceClient>
  );
}
