import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function AssetsPage() {
  return <PlannedRoute currentPath="/assets" backHref="/" section="assets" />;
}
