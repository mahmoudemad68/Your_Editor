import { RouteNotFound } from "../../presentation/workspace/route-states";

/**
 * Non-disclosing 404: it does not say whether the item exists or is only inaccessible. Recovery
 * stays inside the demo; the root not-found (used while the demo is disabled) links to `/`.
 */
export default function DemoNotFound() {
  return (
    <div className="min-h-screen bg-ink text-paper">
      <RouteNotFound homeHref="/demo" homeLabel="All demo scenarios" />
    </div>
  );
}
