import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { PlannedRoute } from "../../../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return (
    <PlannedRoute
      title="Project settings"
      description="Name, members, output preset and creative settings for this project."
      currentPath={`/projects/${projectId}/settings`}
      backHref={`/projects/${projectId}`}
      backLabel="Back to project"
    />
  );
}
