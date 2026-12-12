import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function ComponentsPage() {
  return (
    <PlannedRoute
      title="Components"
      description="Reusable caption and graphic components."
      currentPath="/components"
      backHref="/"
      backLabel="Back to projects"
      section="components"
    />
  );
}
