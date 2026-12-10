import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../../composition/workspace-mode";
import { isDemoId } from "../../../../../../../contracts/identifiers";
import { MediaDetailPage } from "../../../../../../../presentation/media/media-detail-page";

export default async function Page({
  params,
}: {
  params: Promise<{ demoId: string; mediaAssetId: string }>;
}) {
  const { demoId, mediaAssetId } = await params;
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved || !isDemoId(mediaAssetId)) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <MediaDetailPage projectId={demoId} mediaId={mediaAssetId} scenario={resolved.scenario} />
    </DemoWorkspaceClient>
  );
}
