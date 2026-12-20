import { notFound } from "next/navigation";
import { isDemoModeEnabled } from "../../../../../../composition/workspace-mode";
import { isUuidV7 } from "../../../../../../contracts/identifiers";
import { DemoLinkProvider } from "../../../../../../presentation/editor/demo-link";
import { ManualEditor } from "../../../../../../presentation/manual-editor";
import { ProtectedSession } from "../../../../../../presentation/session-view";

/** The [projectId] layout already refuses non-UUIDv7 ids; this guard keeps the page safe alone. */
export default async function EditorPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ media?: string; timeline?: string }>;
}) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  const query = await searchParams;
  // The editor is a full-screen workspace with its own project bar (Figma D/01), so it uses the
  // protected session boundary without the app navigation shell.
  return (
    <ProtectedSession>
      {/* The live AI panel links to the demo only when the server has enabled it (no 404 link). */}
      <DemoLinkProvider href={isDemoModeEnabled() ? "/demo" : null}>
        <ManualEditor
          projectId={projectId}
          {...(typeof query.media === "string" ? { mediaId: query.media } : {})}
          {...(typeof query.timeline === "string" ? { initialTimelineId: query.timeline } : {})}
        />
      </DemoLinkProvider>
    </ProtectedSession>
  );
}
