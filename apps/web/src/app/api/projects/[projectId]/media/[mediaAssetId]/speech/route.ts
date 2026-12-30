import { proxySpeech } from "../../../../../../../composition/speech-proxy";

export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string; mediaAssetId: string }> },
) {
  const { projectId, mediaAssetId } = await context.params;
  return proxySpeech(request, projectId, mediaAssetId);
}
