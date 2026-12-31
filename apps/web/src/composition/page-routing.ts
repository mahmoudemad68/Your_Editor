import { isDemoId, isUuidV7 } from "../contracts/identifiers";
import { isDemoModeEnabled, resolveDemoScenario, resolveDemoWorkspace } from "./workspace-mode";

// Keep static siblings ahead of dynamic segments, as in Next's App Router matcher.
export const PAGE_ROUTE_PATTERNS = [
  "/",
  "/account",
  "/assets",
  "/brand-kits",
  "/components",
  "/demo",
  "/demo/components",
  "/demo/design-system",
  "/demo/projects/[demoId]/editor",
  "/demo/projects/[demoId]/media",
  "/demo/projects/[demoId]/media/[mediaAssetId]",
  "/demo/projects/[demoId]/renders",
  "/demo/projects/[demoId]/runs",
  "/demo/projects/[demoId]/runs/prompts",
  "/demo/projects/[demoId]/runs/[runId]",
  "/demo/workspaces/[scenarioId]",
  "/demo/workspaces/[scenarioId]/projects/[demoId]",
  "/fonts",
  "/onboarding",
  "/projects/new",
  "/projects/[projectId]",
  "/projects/[projectId]/editor",
  "/projects/[projectId]/fonts",
  "/projects/[projectId]/media",
  "/projects/[projectId]/media/[mediaAssetId]",
  "/projects/[projectId]/renders",
  "/projects/[projectId]/runs",
  "/projects/[projectId]/runs/[runId]",
  "/projects/[projectId]/settings",
  "/recovery",
  "/settings",
  "/sign-in",
  "/sign-up",
  "/welcome",
] as const;

export const LOCALIZED_NOT_FOUND_PATH = "/404";

const routes = PAGE_ROUTE_PATTERNS.map((path) => ({ path, parts: path.split("/") }));

function optionalIdentifier(
  search: URLSearchParams,
  name: string,
  validate: (value: unknown) => boolean,
) {
  const values = search.getAll(name);
  return values.length === 0 || (values.length === 1 && validate(values[0]));
}

/** Checks only the public route shape and the same identifiers used by the server guards. */
export function knownDocumentPage(url: URL): boolean {
  let parts: string[];
  try {
    parts = url.pathname.split("/").map(decodeURIComponent);
  } catch {
    return false;
  }

  const match = routes.find(
    (route) =>
      route.parts.length === parts.length &&
      route.parts.every((part, index) => part.startsWith("[") || part === parts[index]),
  );
  if (!match) return false;

  const params = new Map<string, string>();
  for (const [index, part] of match.parts.entries()) {
    if (part.startsWith("[")) params.set(part.slice(1, -1), parts[index] ?? "");
  }
  const { path } = match;
  const demo = path === "/demo" || path.startsWith("/demo/");
  if (demo && !isDemoModeEnabled()) return false;

  const projectId = params.get("projectId");
  if (projectId !== undefined && !isUuidV7(projectId)) return false;
  const demoId = params.get("demoId");
  if (demoId !== undefined && !isDemoId(demoId)) return false;
  if (demoId && path.startsWith("/demo/projects/") && !resolveDemoWorkspace(demoId)) return false;
  const scenarioId = params.get("scenarioId");
  if (scenarioId !== undefined && !resolveDemoScenario(scenarioId)) return false;

  const validate = demo ? isDemoId : isUuidV7;
  for (const name of ["runId", "mediaAssetId"]) {
    const id = params.get(name);
    if (id !== undefined && !validate(id)) return false;
  }
  if (!path.endsWith("/renders")) return true;
  return (
    optionalIdentifier(url.searchParams, "job", validate) &&
    (demo || optionalIdentifier(url.searchParams, "timeline", isUuidV7))
  );
}
