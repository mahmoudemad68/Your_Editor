import { proxyAgentRunEvents } from "../../../../../../../composition/agent-run-proxy";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; runId: string }> };

export async function GET(request: Request, context: Context) {
  const { projectId, runId } = await context.params;
  return proxyAgentRunEvents(request, projectId, runId);
}
