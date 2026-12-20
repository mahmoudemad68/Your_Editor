import { demoEditorEntry } from "../../../../../../composition/workspace-mode";
import { LiveProjectRoute } from "../project-route";
import { renderRouteParameters, type RenderSearchParams } from "./route-parameters";

export const dynamic = "force-dynamic";

/** Deep link to the project's Renders tab and, optionally, an individual job or saved timeline. */
export default async function RendersPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<RenderSearchParams>;
}) {
  const [{ projectId }, query] = await Promise.all([params, searchParams]);
  return (
    <LiveProjectRoute
      {...renderRouteParameters(projectId, query)}
      tab="renders"
      demoEditorHref={demoEditorEntry()}
    />
  );
}
