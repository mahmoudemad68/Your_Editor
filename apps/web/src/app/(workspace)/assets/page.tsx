import { PlannedRoute } from "../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default function AssetsPage() {
  return (
    <PlannedRoute
      title="Assets"
      description="Music, graphics and other reusable assets for your projects."
      currentPath="/assets"
      backHref="/"
      backLabel="Back to projects"
    />
  );
}
