import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function BrandKitsPage() {
  return (
    <PlannedRoute
      title="Brand kits"
      description="Colours, fonts and logos that keep your videos consistent."
      currentPath="/brand-kits"
      backHref="/"
      backLabel="Back to projects"
      section="brandKits"
    />
  );
}
