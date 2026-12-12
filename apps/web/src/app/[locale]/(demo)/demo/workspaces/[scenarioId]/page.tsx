import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../composition/demo-workspace-client";
import { resolveDemoScenario } from "../../../../../../composition/workspace-mode";
import { DemoDashboard } from "../../../../../../presentation/workspace/demo-workspace";

export const dynamic = "force-dynamic";

/** Demo dashboard (Figma B/12). 404 unless the demo is enabled and the scenario exists. */
export default async function DemoWorkspacePage({
  params,
}: {
  params: Promise<{ scenarioId: string }>;
}) {
  const { scenarioId } = await params;
  const resolved = resolveDemoScenario(scenarioId);
  if (!resolved) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <DemoDashboard scenario={resolved.scenario} />
    </DemoWorkspaceClient>
  );
}
