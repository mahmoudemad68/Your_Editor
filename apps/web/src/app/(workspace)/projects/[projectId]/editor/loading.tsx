import { RouteLoading } from "../../../../../presentation/workspace/route-states";

/**
 * Loading boundary for the workspace's async server page. Boundaries sit below any segment that
 * validates identifiers, so an invalid identifier still returns a real HTTP 404.
 */
export default function EditorLoading() {
  return (
    <div className="min-h-screen bg-ink text-paper">
      <RouteLoading label="Loading editor" />
    </div>
  );
}
