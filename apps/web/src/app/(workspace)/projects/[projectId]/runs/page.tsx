import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { RunPage } from "../../../../../presentation/runs/run-pages";

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return <RunPage projectId={projectId.toLowerCase()} />;
}
