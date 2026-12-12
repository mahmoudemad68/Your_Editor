import { notFound } from "next/navigation";
import { demoEditorEntry } from "../../../../../../composition/workspace-mode";
import { isUuidV7 } from "../../../../../../contracts/identifiers";
import { LiveProjectRoute } from "../project-route";

export const dynamic = "force-dynamic";

/** Deep link to the project's Media tab with the upload dialog. */
export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return (
    <LiveProjectRoute
      projectId={projectId}
      tab="media"
      deepLink="media"
      demoEditorHref={demoEditorEntry()}
    />
  );
}
