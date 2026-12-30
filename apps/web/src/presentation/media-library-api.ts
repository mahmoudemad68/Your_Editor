import type { LibraryItem, MediaLibraryApi, MediaPreview } from "../media-library-contract";
import { request } from "./browser-project-api";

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
};
