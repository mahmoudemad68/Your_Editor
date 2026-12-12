import { notFound } from "next/navigation";
import { demoEditorEntry } from "../../../../../composition/workspace-mode";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { LiveProjectRoute } from "./project-route";

// The demo link depends on a server-only flag read per request.
export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return <LiveProjectRoute projectId={projectId} tab="media" demoEditorHref={demoEditorEntry()} />;
}
