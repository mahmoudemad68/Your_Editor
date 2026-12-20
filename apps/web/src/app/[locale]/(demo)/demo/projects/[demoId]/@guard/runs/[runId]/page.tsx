import { notFound } from "next/navigation";
import { isDemoId } from "../../../../../../../../../contracts/identifiers";

export default async function DemoRunGuard({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!isDemoId(runId)) notFound();
  return null;
}
