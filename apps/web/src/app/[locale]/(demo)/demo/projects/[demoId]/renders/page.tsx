import { notFound } from "next/navigation";
import { resolveDemoWorkspace } from "../../../../../../../composition/workspace-mode";
import { isDemoId } from "../../../../../../../contracts/identifiers";
import { DemoProject } from "../../../../../../../presentation/workspace/demo-workspace";

export const dynamic = "force-dynamic";

export default async function DemoRendersPage({
  params,
  searchParams,
}: {
  params: Promise<{ demoId: string }>;
  searchParams: Promise<{ job?: string | string[] }>;
}) {
  const [{ demoId }, { job }] = await Promise.all([params, searchParams]);
  const resolved = resolveDemoWorkspace(demoId);
  if (!resolved || (job !== undefined && !isDemoId(job))) notFound();
  return (
    <DemoProject
      key={`${demoId}:${job ?? ""}`}
      projectId={demoId}
      scenario={resolved.scenario}
      initialTab="renders"
      {...(job ? { renderJobId: job } : {})}
    />
  );
}
