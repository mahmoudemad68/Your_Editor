import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { PlannedRoute } from "../../../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default async function RendersPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return (
    <PlannedRoute
      title="Renders"
      description="Render history and downloads for this project."
      currentPath={`/projects/${projectId}/renders`}
      backHref={`/projects/${projectId}`}
      backLabel="Back to project"
    />
  );
}
