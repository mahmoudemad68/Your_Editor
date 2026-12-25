import { proxyFonts } from "../../../../../../composition/font-proxy";

type Context = { params: Promise<{ projectId: string; path?: string[] }> };

export async function GET(request: Request, context: Context) {
  const { projectId, path } = await context.params;
  return proxyFonts(request, projectId, path ?? []);
}
export const POST = GET;
export const PUT = GET;
