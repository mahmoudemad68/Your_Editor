import { PlannedRoute } from "../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default function FontsPage() {
  return (
    <PlannedRoute
      title="Fonts"
      description="Fonts available for captions and graphics."
      currentPath="/fonts"
      backHref="/"
      backLabel="Back to projects"
    />
  );
}
