"use client";

/**
 * Client composition for workspaces. This module builds the live bundle. The demo bundle is
 * built by ./demo-workspace-client, a separate module so that no demo adapter or fixture is
 * bundled into a live route (verified against the production build output).
 */

import type { ReactNode } from "react";
import { browserAgentRunApi } from "../presentation/agent-run-api";
import { agentRunEvents } from "../presentation/agent-run-stream";
import { browserProjectApi, request } from "../presentation/browser-project-api";
import { browserEditorApi } from "../presentation/editor-api";
import { projectJobEvents } from "../presentation/job-event-stream";
import { browserJobStatusApi } from "../presentation/job-status-api";
import { browserMediaLibraryApi } from "../presentation/media-library-api";
import { browserSilenceApi } from "../presentation/silence-api";
import { WorkspaceProvider } from "../presentation/workspace/workspace-provider";
import { createLiveWorkspace, type LiveWorkspace } from "./live-capabilities";

let liveWorkspace: LiveWorkspace | null = null;

/** The live bundle: the existing same-origin transports plus typed `unavailable` ports. */
function getLiveWorkspace(): LiveWorkspace {
  liveWorkspace ??= createLiveWorkspace({
    projects: browserProjectApi,
    media: browserMediaLibraryApi,
    editor: browserEditorApi,
    silence: browserSilenceApi,
    jobs: browserJobStatusApi,
    jobEvents: projectJobEvents,
    agentRuns: browserAgentRunApi,
    agentRunEvents,
    loadAnalysis: (projectId, mediaAssetId, signal) =>
      request<unknown>(
        `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaAssetId)}/analysis`,
        signal ? { signal } : undefined,
      ),
  });
  return liveWorkspace;
}

/**
 * Live workspace boundary. It takes no mode input: a live route can only ever mount the live
 * bundle, so no query parameter, header or cookie can turn it into a demo.
 */
export function LiveWorkspaceClient({ children }: { children: ReactNode }) {
  return <WorkspaceProvider capabilities={getLiveWorkspace()}>{children}</WorkspaceProvider>;
}
