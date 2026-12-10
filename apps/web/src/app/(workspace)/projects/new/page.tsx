import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default function NewProjectPage() {
  return (
    <PlannedRoute
      title="New project"
      description="Create a project and choose its output and creative settings."
      currentPath="/projects/new"
      backHref="/"
      backLabel="Back to projects"
    />
  );
}
