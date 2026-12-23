import { proxyAgentRuns } from "../../../../../composition/agent-run-proxy";

type Context = { params: Promise<{ projectId: string }> };

export async function GET(request: Request, context: Context) {
  return proxyAgentRuns(request, (await context.params).projectId);
}
export const POST = GET;
