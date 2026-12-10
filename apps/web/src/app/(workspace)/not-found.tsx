import { RouteNotFound } from "../../presentation/workspace/route-states";

/** Non-disclosing 404: it does not say whether the item exists or is only inaccessible. */
export default function WorkspaceNotFound() {
  return (
    <div className="min-h-screen bg-ink text-paper">
      <RouteNotFound />
    </div>
  );
}
