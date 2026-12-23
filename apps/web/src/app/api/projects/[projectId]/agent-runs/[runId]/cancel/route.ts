import { proxyAgentRun } from "../../../../../../../composition/agent-run-proxy";

type Context = { params: Promise<{ projectId: string; runId: string }> };

export async function POST(request: Request, context: Context) {
  const { projectId, runId } = await context.params;
  return proxyAgentRun(request, projectId, runId);
}
