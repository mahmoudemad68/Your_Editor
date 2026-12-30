import { CORRELATION_HEADER } from "@editagent/shared";

import { projectErrorMessages as copy } from "../contracts/proxy-errors";
import { createGeneratedClient } from "../generated/client";
import type { ApiResult, ProjectApi, RequestOptions, UploadDeclaration } from "../project-contract";
import type { MediaLibraryApi } from "../media-library-contract";

export interface ProjectApiOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly correlationId?: string;
  readonly requestHeaders?: Headers;
}

/**
 * HTTP adapter for the generated OpenAPI client.
 * It does not add an actor header, a user id, or a development token.
 * The composition root forwards the incoming cookie and explicit CSRF header.
 */
export function createHttpProjectApi(
  options: ProjectApiOptions,
): ProjectApi & Omit<MediaLibraryApi, "getSpeechSlice"> {
  const baseFetch = options.fetchImpl ?? fetch;
  const fetchImpl: typeof fetch = (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    options.requestHeaders?.forEach((value, key) => headers.set(key, value));
    if (options.correlationId !== undefined) headers.set(CORRELATION_HEADER, options.correlationId);
    return baseFetch(input, { ...init, headers, cache: "no-store", redirect: "error" });
  };
  const client = createGeneratedClient(options.baseUrl, fetchImpl);
  return {
    async listMedia(projectId, options) {
      try {
        const result = await client.GET("/projects/{projectId}/media", {
          params: { path: { projectId } },
          signal: options?.signal,
        });
        if (result.response.ok && Array.isArray(result.data?.media))
          return { ok: true, data: result.data.media };
        return failureResult(result.response, result.error);
      } catch (error) {
        if (error instanceof SyntaxError) {
          return { ok: false, status: 0, message: copy.PROJECT_REQUEST_FAILED };
        }
        return unreachable();
      }
    },
    async getMediaPreview(projectId, mediaAssetId, options) {
      try {
        const result = await client.GET("/projects/{projectId}/media/{mediaAssetId}/preview", {
          params: {
            path: { projectId, mediaAssetId },
            ...(options?.speechAudio ? { query: { speechAudio: "true" } } : {}),
          },
          signal: options?.signal,
        });
        if (result.response.ok && result.data !== undefined) return { ok: true, data: result.data };
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async listProjects() {
      try {
        const result = await client.GET("/projects");
        if (result.response.ok && result.data !== undefined) {
          return { ok: true, data: result.data.projects };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async createProject(name: string) {
      try {
        const result = await client.POST("/projects", { body: { name } });
        if (result.response.ok && result.data !== undefined) {
          return { ok: true, data: result.data };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async renameProject(projectId: string, name: string) {
      try {
        const result = await client.PATCH("/projects/{projectId}", {
          params: { path: { projectId } },
          body: { name },
        });
        if (result.response.ok && result.data !== undefined) {
          return { ok: true, data: result.data };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async deleteProject(projectId: string) {
      try {
        const result = await client.DELETE("/projects/{projectId}", {
          params: { path: { projectId } },
        });
        if (result.response.status === 204) {
          return { ok: true, data: undefined };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async beginUpload(projectId: string, body: UploadDeclaration, options?: RequestOptions) {
      try {
        const result = await client.POST("/projects/{projectId}/uploads", {
          params: { path: { projectId } },
          body,
          signal: options?.signal,
        });
        if (result.response.ok && result.data !== undefined) {
          return { ok: true, data: result.data };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async completeUpload(projectId: string, body: UploadDeclaration, options?: RequestOptions) {
      try {
        const result = await client.POST("/projects/{projectId}/uploads/complete", {
          params: { path: { projectId } },
          body,
          signal: options?.signal,
        });
        if (result.response.ok && result.data !== undefined) {
          return { ok: true, data: result.data };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
    async getMediaDetails(projectId: string, mediaAssetId: string, options?: RequestOptions) {
      try {
        const result = await client.GET("/projects/{projectId}/media/{mediaAssetId}", {
          params: { path: { projectId, mediaAssetId } },
          signal: options?.signal,
        });
        if (result.response.ok && result.data !== undefined) {
          return { ok: true, data: result.data };
        }
        return failureResult(result.response, result.error);
      } catch {
        return unreachable();
      }
    },
  };
}

function failureResult(response: Response, error: unknown): ApiResult<never> {
  return { ok: false, status: response.status, message: failureMessage(response.status, error) };
}

function failureMessage(status: number, error: unknown): string {
  if (status === 401) return copy.PROJECT_SIGN_IN_REQUIRED;
  if (status === 404) return copy.PROJECT_NOT_FOUND;

  // The upstream contract has no codes for these cases. Match its fixed literals
  // at their documented statuses to retain our existing localized copy.
  const legacy =
    typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
  if (status === 403 && legacy === copy.PROJECT_DELETE_FORBIDDEN)
    return copy.PROJECT_DELETE_FORBIDDEN;
  if (status === 409) {
    if (legacy === copy.PROJECT_CONFLICT) return copy.PROJECT_CONFLICT;
    if (legacy === copy.UPLOAD_OBJECT_MISMATCH) return copy.UPLOAD_OBJECT_MISMATCH;
  }
  if (status === 502 && legacy === copy.OBJECT_STORAGE_UNAVAILABLE)
    return copy.OBJECT_STORAGE_UNAVAILABLE;
  if (status >= 500) return copy.PROJECT_SERVICE_UNAVAILABLE;
  return copy.PROJECT_REQUEST_FAILED;
}

function unreachable(): ApiResult<never> {
  return { ok: false, status: 0, message: copy.PROJECT_SERVICE_UNREACHABLE };
}
