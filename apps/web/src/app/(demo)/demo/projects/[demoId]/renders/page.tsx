import { notFound } from "next/navigation";
import { resolveDemoWorkspace } from "../../../../../../composition/workspace-mode";
import { isDemoId } from "../../../../../../contracts/identifiers";
import { RenderWorkspace } from "../../../../../../presentation/export/render-workspace";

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
    <RenderWorkspace
      key={`${demoId}:${job ?? ""}`}
      projectId={demoId}
      timelineId={resolved.scenario.timelineId}
      defaultLocale={resolved.scenario.languages[0] === "ar" ? "ar" : "en"}
      {...(job ? { jobId: job } : {})}
    />
  );
}
