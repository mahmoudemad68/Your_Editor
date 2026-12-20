import { notFound } from "next/navigation";
import { isDemoId } from "../../../../../../../../../contracts/identifiers";

export default async function DemoMediaGuard({
  params,
}: {
  params: Promise<{ mediaAssetId: string }>;
}) {
  const { mediaAssetId } = await params;
  if (!isDemoId(mediaAssetId)) notFound();
  return null;
}
