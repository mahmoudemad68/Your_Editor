import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../../contracts/identifiers";
import { MediaDetailPage } from "../../../../../../presentation/media/media-detail-page";

export default async function Page({
  params,
}: {
  params: Promise<{ projectId: string; mediaAssetId: string }>;
}) {
  const { projectId, mediaAssetId } = await params;
  if (!isUuidV7(projectId) || !isUuidV7(mediaAssetId)) notFound();
  return (
    <MediaDetailPage projectId={projectId.toLowerCase()} mediaId={mediaAssetId.toLowerCase()} />
  );
}
