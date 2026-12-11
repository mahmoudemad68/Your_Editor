"use client";
import type { EditorApi } from "../editor-contract";
import { browserEditorApi } from "./editor-api";
import { EditorWorkspace } from "./editor/editor-workspace";
import { useOptionalWorkspace } from "./workspace/workspace-provider";

export { secondsToUs } from "./editor/time";

/**
 * The video editor workspace for one project. Inside a workspace it uses that workspace's ports
 * (live or demo); an explicit `api` overrides it, and outside a workspace it falls back to the live
 * same-origin editor transport. Rendering needs the workspace's export port, and job progress uses
 * the workspace's shared project job stream.
 */
export function ManualEditor({
  projectId,
  mediaId,
  initialTimelineId,
  api,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api?: EditorApi;
}) {
  const workspace = useOptionalWorkspace();
  return (
    <EditorWorkspace
      projectId={projectId}
      {...(mediaId ? { mediaId } : {})}
      {...(initialTimelineId ? { initialTimelineId } : {})}
      api={api ?? workspace?.editor ?? browserEditorApi}
      workspace={workspace}
    />
  );
}
