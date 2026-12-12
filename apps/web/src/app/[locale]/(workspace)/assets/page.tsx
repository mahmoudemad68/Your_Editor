import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function AssetsPage() {
  return (
    <PlannedRoute
      title="Assets"
      description="Music, graphics and other reusable assets for your projects."
      currentPath="/assets"
      backHref="/"
      backLabel="Back to projects"
      section="assets"
    />
  );
}
