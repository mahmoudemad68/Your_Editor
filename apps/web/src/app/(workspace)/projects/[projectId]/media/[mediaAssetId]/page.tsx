import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../../contracts/identifiers";
import { PlannedRoute } from "../../../../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default async function MediaDetailPage({
  params,
}: {
  params: Promise<{ projectId: string; mediaAssetId: string }>;
}) {
  const { projectId, mediaAssetId } = await params;
  if (!isUuidV7(projectId) || !isUuidV7(mediaAssetId)) notFound();
  return (
    <PlannedRoute
      title="Media details"
      description="Source preview, technical details and analysis for one media file."
      currentPath={`/projects/${projectId}/media/${mediaAssetId}`}
      backHref={`/projects/${projectId}`}
      backLabel="Back to project"
    />
  );
}
