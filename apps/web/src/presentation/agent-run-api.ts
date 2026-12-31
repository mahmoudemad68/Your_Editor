import type { AgentRunApi } from "../agent-run-contract";
import { request } from "./browser-project-api";

const root = (project: string) => `/api/projects/${encodeURIComponent(project)}/agent-runs`;
const withSignal = (signal: AbortSignal | undefined): RequestInit => (signal ? { signal } : {});
const post = (body: object, signal: AbortSignal | undefined): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
  ...withSignal(signal),
});

export const browserAgentRunApi: AgentRunApi = {
  list: (project, before, signal) =>
    request(
      `${root(project)}${before ? `?before=${encodeURIComponent(before)}` : ""}`,
      withSignal(signal),
    ),
  read: (project, run, signal) =>
    request(`${root(project)}/${encodeURIComponent(run)}`, withSignal(signal)),
  start: (project, { idempotencyKey, source }, signal) =>
    request(
      root(project),
      post(
        {
          idempotencyKey,
          ...(source ? { timelineId: source.timelineId, stateSha256: source.stateSha256 } : {}),
          ...(source?.target
            ? {
                targetPlatform: source.target.platform,
                targetDurationUs: source.target.durationUs,
                ...(source.target.musicMood ? { targetMusicMood: source.target.musicMood } : {}),
                ...(source.target.broll ? { targetBroll: true } : {}),
              }
            : {}),
        },
        signal,
      ),
    ),
  cancel: (project, run, signal) =>
    request(`${root(project)}/${encodeURIComponent(run)}/cancel`, post({}, signal)),
};
