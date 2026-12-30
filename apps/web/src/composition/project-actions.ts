import { acceptCorrelationId, createCorrelationId } from "@editagent/shared";

import { isDemoIdentifier } from "../contracts/identifiers";
import { loadWebConfig } from "../infrastructure/config";
import { createHttpProjectApi } from "../infrastructure/project-api";
import type {
  ApiResult,
  BeginUpload,
  MediaAssetRecord,
  MediaDetails,
  ProjectRecord,
  UploadDeclaration,
} from "../project-contract";

function api(request?: Request) {
  const headers = new Headers();
  for (const name of ["cookie", "x-editagent-csrf"]) {
    const value = request?.headers.get(name);
    if (value != null) headers.set(name, value);
  }
  const correlationId = request === undefined ? undefined : correlationIdFromRequest(request);
  return createHttpProjectApi({
    baseUrl: loadWebConfig().apiBaseUrl,
    requestHeaders: headers,
    ...(correlationId === undefined ? {} : { correlationId }),
  });
}

/**
 * Demo identifiers (`demo_…`) belong to the isolated demo workspace and are never forwarded to
 * the production API. Production identities and every other value pass through unchanged.
 */
function demoIdentityRefused(...ids: string[]): { ok: false; status: 404; message: string } | null {
  return ids.some(isDemoIdentifier)
    ? { ok: false, status: 404, message: "The project was not found." }
    : null;
}

export function correlationIdFromRequest(request: Request): string {
  return (
    acceptCorrelationId(request.headers.get("x-request-id") ?? undefined) ?? createCorrelationId()
  );
}

export async function listProjects(
  request?: Request,
): Promise<ApiResult<readonly ProjectRecord[]>> {
  return api(request).listProjects();
}

export async function createProject(
  name: string,
  request?: Request,
): Promise<ApiResult<ProjectRecord>> {
  return api(request).createProject(name);
}

export async function renameProject(
  projectId: string,
  name: string,
  request?: Request,
): Promise<ApiResult<ProjectRecord>> {
  return demoIdentityRefused(projectId) ?? api(request).renameProject(projectId, name);
}

export async function deleteProject(
  projectId: string,
  request?: Request,
): Promise<ApiResult<void>> {
  return demoIdentityRefused(projectId) ?? api(request).deleteProject(projectId);
}

export async function beginUpload(
  projectId: string,
  body: UploadDeclaration,
  request?: Request,
): Promise<ApiResult<BeginUpload>> {
  return demoIdentityRefused(projectId) ?? api(request).beginUpload(projectId, body);
}

export async function completeUpload(
  projectId: string,
  body: UploadDeclaration,
  request?: Request,
): Promise<ApiResult<MediaAssetRecord>> {
  return demoIdentityRefused(projectId) ?? api(request).completeUpload(projectId, body);
}

export async function getMediaDetails(
  projectId: string,
  mediaAssetId: string,
  request?: Request,
): Promise<ApiResult<MediaDetails>> {
  return (
    demoIdentityRefused(projectId, mediaAssetId) ??
    api(request).getMediaDetails(projectId, mediaAssetId)
  );
}

export async function listMedia(projectId: string, request: Request) {
  return demoIdentityRefused(projectId) ?? api(request).listMedia(projectId);
}

/** Forwards one known query value. Any other query of the browser stops here. */
export async function getMediaPreview(projectId: string, mediaAssetId: string, request: Request) {
  const speechAudio = new URL(request.url).searchParams.get("speechAudio") === "true";
  return (
    demoIdentityRefused(projectId, mediaAssetId) ??
    api(request).getMediaPreview(projectId, mediaAssetId, { speechAudio })
  );
}
