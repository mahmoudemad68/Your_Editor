import { PlannedRoute } from "../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default function BrandKitsPage() {
  return (
    <PlannedRoute
      title="Brand kits"
      description="Colours, fonts and logos that keep your videos consistent."
      currentPath="/brand-kits"
      backHref="/"
      backLabel="Back to projects"
    />
  );
}
