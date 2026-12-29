import { proxyDerivationJob } from "../../../../../../../../composition/job-proxy";
export const dynamic = "force-dynamic";
export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string; mediaAssetId: string }> },
) {
  const { projectId, mediaAssetId } = await context.params;
  return proxyDerivationJob(request, projectId, mediaAssetId, true);
}
