"use client";
import type { EditorApi } from "../editor-contract";
import type { JobEventStream } from "../job-contract";
import { browserEditorApi } from "./editor-api";
import { EditorWorkspace } from "./editor/editor-workspace";
import { projectJobEvents } from "./job-event-stream";
import { useOptionalWorkspace } from "./workspace/workspace-provider";

export { secondsToUs } from "./editor/time";

/**
 * The video editor workspace for one project. Inside a workspace it uses that workspace's ports
 * (live or demo); explicit `api`/`stream` override them, and outside a workspace it falls back to
 * the live same-origin transports, as the original manual editor did.
 */
export function ManualEditor({
  projectId,
  mediaId,
  initialTimelineId,
  api,
  stream,
}: {
  projectId: string;
  mediaId?: string;
  initialTimelineId?: string;
  api?: EditorApi;
  stream?: JobEventStream;
}) {
  const workspace = useOptionalWorkspace();
  return (
    <EditorWorkspace
      projectId={projectId}
      {...(mediaId ? { mediaId } : {})}
      {...(initialTimelineId ? { initialTimelineId } : {})}
      api={api ?? workspace?.editor ?? browserEditorApi}
      stream={stream ?? workspace?.jobEvents ?? projectJobEvents}
      workspace={workspace}
    />
  );
}
