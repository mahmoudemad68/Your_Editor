"use client";

import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { useWorkspace } from "../workspace/workspace-provider";
import { EditorWorkspace } from "./editor-workspace";

/**
 * The editor workspace on a demo scenario. Every port comes from the enclosing demo workspace;
 * there is no fallback to live transports.
 */
export function DemoEditor({ scenario }: { scenario: DemoScenarioSummary }) {
  const workspace = useWorkspace();
  return (
    <EditorWorkspace
      projectId={scenario.projectId}
      initialTimelineId={scenario.timelineId}
      api={workspace.editor}
      stream={workspace.jobEvents}
      workspace={workspace}
    />
  );
}
