import type { EditorApi } from "../editor-contract";
import { request } from "./browser-project-api";

export type { EditorApi };

const root = (project: string) => `/api/projects/${encodeURIComponent(project)}/editor`;
const post = (body: object, signal: AbortSignal): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
  signal,
});
export const browserEditorApi: EditorApi = {
  create: (p, mediaAssetId, signal) => request(root(p), post({ mediaAssetId }, signal)),
  read: (p, id, signal) => request(`${root(p)}/${encodeURIComponent(id)}`, { signal }),
  edit: (p, id, operation, body, signal) =>
    request(`${root(p)}/${encodeURIComponent(id)}/${operation}`, post(body, signal)),
  render: (p, id, stateSha256, requestId, signal) =>
    request(
      `${root(p)}/${encodeURIComponent(id)}/render`,
      post({ stateSha256, requestId }, signal),
    ),
  job: (p, id, signal) => request(`${root(p)}/exports/${encodeURIComponent(id)}`, { signal }),
  cancel: (p, id, signal) =>
    request(`${root(p)}/exports/${encodeURIComponent(id)}/cancel`, post({}, signal)),
  download: (p, id, signal) =>
    request(`${root(p)}/exports/${encodeURIComponent(id)}/download`, { signal }),
};
