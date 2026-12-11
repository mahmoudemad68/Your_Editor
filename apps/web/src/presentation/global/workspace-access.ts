import { isDemoId, isUuidV7 } from "../../contracts/identifiers";
import { DEMO_STORAGE_PREFIX, type WorkspaceMode } from "../../contracts/workspace-mode";
import type { ProjectRecord } from "../../project-contract";

export interface ProjectScope {
  id: string;
  editor: string | null;
  media: string;
  renders: string;
  runs: string;
  settings: string;
}

export function projectScope(
  path: string,
  mode: WorkspaceMode,
  sampleProjectId: string | null = null,
): ProjectScope | null {
  const parts = path.split("/");
  if (mode.kind === "live") {
    const id = parts[2];
    if (parts[1] !== "projects" || id === undefined || !isUuidV7(id)) return null;
    const base = `/projects/${id.toLowerCase()}`;
    return {
      id: id.toLowerCase(),
      editor: `${base}/editor`,
      media: `${base}/media`,
      renders: `${base}/renders`,
      runs: `${base}/runs`,
      settings: `${base}/settings`,
    };
  }
  const inScenario =
    parts[1] === "demo" &&
    parts[2] === "workspaces" &&
    parts[3] === encodeURIComponent(mode.scenarioId) &&
    parts[4] === "projects";
  const directEditor = parts[1] === "demo" && parts[2] === "projects";
  const id = inScenario ? parts[5] : directEditor ? parts[3] : undefined;
  if (id === undefined || !isDemoId(id)) return null;
  const base = `/demo/workspaces/${encodeURIComponent(mode.scenarioId)}/projects/${id}`;
  const sampleBase = id === sampleProjectId ? `/demo/projects/${id}` : null;
  return {
    id,
    editor: sampleBase ? `${sampleBase}/editor` : null,
    media: sampleBase ? `${sampleBase}/media` : base,
    renders: `${base}?tab=renders`,
    runs: sampleBase ? `${sampleBase}/runs` : `${base}?tab=runs`,
    settings: `${base}?tab=settings`,
  };
}

export type Access =
  | { kind: "ready"; role: ProjectRecord["role"] }
  | { kind: "unavailable" | "maintenance" | "error" }
  | { kind: "limited"; retryAt: number | null };

export function retryDeadline(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const deadline = now + Number(text) * 1000;
    return Number.isSafeInteger(deadline) ? deadline : null;
  }
  // Retry-After also permits an HTTP-date. Reject other strings accepted by Date.parse.
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(text))
    return null;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(now, date) : null;
}

export function projectRole(data: unknown, projectId: string): Access {
  const project: unknown = Array.isArray(data)
    ? data.find(
        (row: unknown) => row && typeof row === "object" && "id" in row && row.id === projectId,
      )
    : undefined;
  if (project && typeof project === "object" && "role" in project) {
    const { role } = project;
    if (role === "owner" || role === "editor" || role === "viewer") return { kind: "ready", role };
  }
  return { kind: "unavailable" };
}

/** The project BFF reports failures via an envelope, while a gateway can set HTTP status. */
export async function accessFromResponse(response: Response, projectId: string): Promise<Access> {
  const result: unknown = response.ok ? await response.json() : null;
  if (
    result &&
    typeof result === "object" &&
    "ok" in result &&
    result.ok === true &&
    "data" in result
  )
    return projectRole(result.data, projectId);

  const status =
    result && typeof result === "object" && "status" in result ? result.status : response.status;
  switch (status) {
    case 401:
    case 403:
    case 404:
      return { kind: "unavailable" };
    case 429:
      return { kind: "limited", retryAt: retryDeadline(response.headers.get("retry-after")) };
    case 503:
      return { kind: "maintenance" };
    default:
      return { kind: "error" };
  }
}

/** Only the demo namespace is reset. Enumerate first because removing shifts Storage indexes. */
export function clearDemoStorage(storage: Pick<Storage, "length" | "key" | "removeItem">): void {
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (key?.startsWith(DEMO_STORAGE_PREFIX)) storage.removeItem(key);
  }
}
