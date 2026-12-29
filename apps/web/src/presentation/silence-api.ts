import type { SilenceReviewApi } from "../silence-contract";
import { request } from "./browser-project-api";

const root = (project: string, timeline: string) =>
  `/api/projects/${encodeURIComponent(project)}/editor/${encodeURIComponent(timeline)}/silence-removals`;
const post = (body: object, signal: AbortSignal): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
  signal,
});

export const browserSilenceApi: SilenceReviewApi = {
  propose: (project, timeline, clipId, paddingUs, signal) =>
    request(
      `${root(project, timeline)}/proposal?${new URLSearchParams({ clipId, paddingUs }).toString()}`,
      { signal },
    ),
  history: (project, timeline, signal) => request(root(project, timeline), { signal }),
  apply: (project, timeline, confirmation, signal) =>
    request(root(project, timeline), post(confirmation, signal)),
  undo: (project, timeline, command, stateSha256, signal) =>
    request(
      `${root(project, timeline)}/${encodeURIComponent(command)}/undo`,
      post({ stateSha256 }, signal),
    ),
};
