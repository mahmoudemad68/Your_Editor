import { PlannedRoute } from "../../../../presentation/workspace/planned-route";

/** Coming-later area (labelled in the navigation too). Protected like the dashboard. */
export default function ComponentsPage() {
  return <PlannedRoute currentPath="/components" backHref="/" section="components" />;
}
