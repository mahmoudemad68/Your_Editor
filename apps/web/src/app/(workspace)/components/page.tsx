import { PlannedRoute } from "../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default function ComponentsPage() {
  return (
    <PlannedRoute
      title="Components"
      description="Reusable caption and graphic components."
      currentPath="/components"
      backHref="/"
      backLabel="Back to projects"
    />
  );
}
