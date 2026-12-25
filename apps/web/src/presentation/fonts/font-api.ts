import {
  type FontApi,
  type FontDeclaration,
  type FontRecord,
  type FontResult,
  type FontSelection,
  isFontFailure,
} from "../../contracts/fonts-port";
import { sessionClient } from "../session-client";

/** Longer than the wait and the validation in the API, and than the limit of the server route. */
const VALIDATION_TIMEOUT_MS = 65_000;

async function call<T>(
  projectId: string,
  path: string,
  init: { method?: "POST" | "PUT"; body?: unknown; signal?: AbortSignal } = {},
): Promise<FontResult<T>> {
  const { method = "GET", body, signal } = init;
  try {
    const response = await sessionClient.authenticatedFetch(
      `/api/projects/${encodeURIComponent(projectId)}/fonts${path}`,
      {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
      },
    );
    const answer = (await response.json()) as Partial<FontResult<T>> | null;
    if (answer?.ok === true) return answer as FontResult<T>;
    if (answer?.ok === false && isFontFailure(answer.code)) return answer as FontResult<T>;
    return { ok: false, status: response.status, code: "unavailable" };
  } catch {
    return { ok: false, status: 0, code: "unavailable" };
  }
}

function field<T, R>(result: FontResult<T>, read: (data: T) => R): FontResult<R> {
  return result.ok ? { ok: true, data: read(result.data) } : result;
}

/** Browser transport. The server routes of this app forward it to the Project API. */
export const browserFontApi: FontApi = {
  list: async (projectId, signal) =>
    field(
      await call<{ fonts: readonly FontRecord[] }>(projectId, "", { signal }),
      ({ fonts }) => fonts,
    ),
  file: (projectId, fontId, signal) =>
    call(projectId, `/${encodeURIComponent(fontId)}/file`, { signal }),
  beginUpload: (projectId, body: FontDeclaration) =>
    call(projectId, "/uploads", { method: "POST", body }),
  completeUpload: (projectId, body: FontDeclaration) =>
    call(projectId, "/uploads/complete", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(VALIDATION_TIMEOUT_MS),
    }),
  selection: async (projectId, signal) =>
    field(
      await call<{ fonts: FontSelection }>(projectId, "/selection", { signal }),
      ({ fonts }) => fonts,
    ),
  saveSelection: async (projectId, fonts) =>
    field(
      await call<{ fonts: FontSelection }>(projectId, "/selection", {
        method: "PUT",
        body: { fonts },
      }),
      (saved) => saved.fonts,
    ),
};
