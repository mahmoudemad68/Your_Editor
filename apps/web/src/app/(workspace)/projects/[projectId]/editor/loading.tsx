import { RouteLoading } from "../../../../../presentation/workspace/route-states";

/**
 * Loading boundary for the editor's async server page. It sits below the [projectId] layout,
 * which refuses non-UUIDv7 identifiers before anything streams, so an invalid identifier still
 * returns a real HTTP 404 status.
 */
export default function EditorLoading() {
  return (
    <div className="min-h-screen bg-ink text-paper">
      <RouteLoading label="Loading editor" />
    </div>
  );
}
