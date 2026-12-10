import { PlannedRoute } from "../../../presentation/workspace/planned-route";

/** Placeholder; a later batch builds this page. Protected like the dashboard. */
export default function AccountPage() {
  return (
    <PlannedRoute
      title="Account"
      description="Your sign-in identity and session."
      currentPath="/account"
      backHref="/"
      backLabel="Back to projects"
    />
  );
}
