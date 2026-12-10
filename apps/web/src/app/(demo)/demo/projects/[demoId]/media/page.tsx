import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../composition/workspace-mode";
import { MediaPage } from "../../../../../../presentation/media/media-page";

export default async function Page({ params }: { params: Promise<{ demoId: string }> }) {
  const { demoId } = await params;
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <MediaPage projectId={demoId} scenario={resolved.scenario} />
    </DemoWorkspaceClient>
  );
}
