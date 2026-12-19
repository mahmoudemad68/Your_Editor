import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function BrandKitsPage() {
  return <PlannedRoute currentPath="/brand-kits" backHref="/" section="brandKits" />;
}
