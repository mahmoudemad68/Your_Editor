import { notFound } from "next/navigation";
import { isUuidV7 } from "../../../../../contracts/identifiers";
import { MediaPage } from "../../../../../presentation/media/media-page";

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!isUuidV7(projectId)) notFound();
  return <MediaPage projectId={projectId.toLowerCase()} />;
}
