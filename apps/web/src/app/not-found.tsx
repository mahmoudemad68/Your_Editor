import { RouteNotFound } from "../presentation/workspace/route-states";

/** Application-wide 404, including every demo route while the demo is disabled. */
export default function NotFound() {
  return (
    <div className="min-h-screen bg-ink text-paper">
      <RouteNotFound />
    </div>
  );
}
