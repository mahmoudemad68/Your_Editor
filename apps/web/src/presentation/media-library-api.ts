import type { LibraryItem, MediaLibraryApi, MediaPreview } from "../media-library-contract";
import { bffErrorCode } from "../contracts/proxy-errors";
import { readSpeechSlice } from "../speech-slice";
import { request } from "./browser-project-api";
import { sessionClient } from "./session-client";

const SPEECH_TIMEOUT_MS = 20_000;

export const browserMediaLibraryApi: MediaLibraryApi = {
  async listMedia(project, options) {
    const result = await request<readonly LibraryItem[]>(
      `/api/projects/${encodeURIComponent(project)}/media`,
      { signal: options?.signal },
    );
    return result.ok && !Array.isArray(result.data)
      ? { ok: false, status: 200, message: "The request was not completed." }
      : result;
  },
  getMediaPreview: (project, media, options) =>
    request<MediaPreview>(
      `/api/projects/${encodeURIComponent(project)}/media/${encodeURIComponent(media)}/preview${options?.speechAudio ? "?speechAudio=true" : ""}`,
      { signal: options?.signal },
    ),
  async getSpeechSlice(project, media, range, options) {
    const timeout = AbortSignal.timeout(SPEECH_TIMEOUT_MS);
    try {
      const response = await sessionClient.authenticatedFetch(
        `/api/projects/${encodeURIComponent(project)}/media/${encodeURIComponent(media)}/speech?${new URLSearchParams({ startUs: range.startUs, endUs: range.endUs })}`,
        { signal: options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout },
      );
      if (response.ok) {
        const data = await readSpeechSlice(response, range);
        return data
          ? { ok: true, data }
          : { ok: false, status: 502, message: "The request was not completed." };
      }
      const body = (await response.json()) as { code?: unknown } | null;
      return { ok: false, status: response.status, message: bffErrorCode(body?.code) ?? "" };
    } catch {
      return { ok: false, status: 0, message: "The Project service could not be reached." };
    }
  },
};
