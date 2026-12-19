import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../../../composition/demo-workspace-client";
import { resolveDemoScenario } from "../../../../../../../../composition/workspace-mode";
import { isDemoId } from "../../../../../../../../contracts/identifiers";
import { DemoProject } from "../../../../../../../../presentation/workspace/demo-workspace";

export const dynamic = "force-dynamic";

/**
 * Demo project page (Figma B/36). 404 unless the demo is enabled, the scenario exists and the
 * identifier is a `demo_` identity; production identities never open here. Sample projects
 * created in this browser are resolved by the demo project port and show the non-disclosing
 * unavailable state when unknown.
 */
export default async function DemoProjectPage({
  params,
}: {
  params: Promise<{ scenarioId: string; demoId: string }>;
}) {
  const { scenarioId, demoId } = await params;
  const resolved = resolveDemoScenario(scenarioId);
  if (!resolved || !isDemoId(demoId)) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <DemoProject scenario={resolved.scenario} projectId={demoId} urlTabs />
    </DemoWorkspaceClient>
  );
}
