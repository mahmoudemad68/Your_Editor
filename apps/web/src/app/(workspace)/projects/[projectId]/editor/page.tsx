import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { AppShell } from "../../../../../presentation/shell";
import { ManualEditor } from "../../../../../presentation/manual-editor";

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
  return (
    <AppShell currentPath={`/projects/${projectId}`}>
      <ManualEditor
        projectId={projectId}
        {...(typeof query.media === "string" ? { mediaId: query.media } : {})}
        {...(typeof query.timeline === "string" ? { initialTimelineId: query.timeline } : {})}
      />
    </AppShell>
  );
}
