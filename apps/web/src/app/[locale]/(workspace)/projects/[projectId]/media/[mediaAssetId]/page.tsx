import { notFound } from "next/navigation";
import { demoEditorEntry } from "../../../../../../../composition/workspace-mode";
import { isUuidV7 } from "../../../../../../../contracts/identifiers";
import { LiveProjectRoute } from "../../project-route";

export const dynamic = "force-dynamic";

export default async function Page({
  params,
}: {
  params: Promise<{ projectId: string; mediaAssetId: string }>;
}) {
  const { projectId, mediaAssetId } = await params;
  if (!isUuidV7(projectId) || !isUuidV7(mediaAssetId)) notFound();
  const mediaId = mediaAssetId.toLowerCase();
  return (
    <LiveProjectRoute
      projectId={projectId}
      tab="media"
      deepLink={`media/${mediaId}`}
      mediaId={mediaId}
      demoEditorHref={demoEditorEntry()}
    />
  );
}
