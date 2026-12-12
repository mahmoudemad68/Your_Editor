import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function FontsPage() {
  return (
    <PlannedRoute
      title="Fonts"
      description="Fonts available for captions and graphics."
      currentPath="/fonts"
      backHref="/"
      backLabel="Back to projects"
      section="fonts"
    />
  );
}
