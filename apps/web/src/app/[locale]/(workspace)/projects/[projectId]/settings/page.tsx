import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../../contracts/identifiers";
import { demoEditorEntry } from "../../../../../../composition/workspace-mode";
import { LiveProjectRoute } from "../project-route";

export const dynamic = "force-dynamic";

/** Deep link to the project's Settings tab. */
export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return (
    <LiveProjectRoute projectId={projectId} tab="settings" demoEditorHref={demoEditorEntry()} />
  );
}
