import { notFound } from "next/navigation";
import { DemoWorkspaceClient } from "../../../../../../composition/demo-workspace-client";
import { resolveDemoWorkspace } from "../../../../../../composition/workspace-mode";
import { DemoEditorPlaceholder } from "../../../../../../presentation/workspace/demo-editor-placeholder";

export const dynamic = "force-dynamic";

/**
 * Demo editor placeholder. 404 unless the demo is enabled and the identifier is a known
 * `demo_` project; a production project identity never opens here.
 */
export default async function DemoEditorPage({ params }: { params: Promise<{ demoId: string }> }) {
  const { demoId } = await params;
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved) notFound();
  return (
    <DemoWorkspaceClient mode={resolved.mode}>
      <DemoEditorPlaceholder scenario={resolved.scenario} />
    </DemoWorkspaceClient>
  );
}
