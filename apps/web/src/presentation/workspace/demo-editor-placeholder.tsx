"use client";

import { useEffect, useState } from "react";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import type { EditorTimeline } from "../../editor-contract";
import type { ProjectRecord } from "../../project-contract";
import { ScenarioTitle } from "./scenario-title";
import { useWorkspace } from "./workspace-provider";

/** Integer microseconds → "45.000 s" without floating-point conversion. */
function formatUs(microseconds: string): string {
  const value = BigInt(microseconds);
  const milliseconds = ((value % 1_000_000n) / 1000n).toString().padStart(3, "0");
  return `${value / 1_000_000n}.${milliseconds} s`;
}

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; project: ProjectRecord; timeline: EditorTimeline };

/**
 * Placeholder for the demo editor. It proves the demo capability bundle is mounted by reading the
 * sample project and timeline through the workspace ports; the full editor arrives in a later
 * batch.
 */
export function DemoEditorPlaceholder({ scenario }: { scenario: DemoScenarioSummary }) {
  const workspace = useWorkspace();
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const projects = await workspace.projects.listProjects();
      const timeline = await workspace.editor.read(
        scenario.projectId,
        scenario.timelineId,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const project = projects.ok
        ? projects.data.find((item) => item.id === scenario.projectId)
        : undefined;
      if (!project || !timeline.ok) {
        setState({ status: "error", message: "The sample project could not be opened." });
        return;
      }
      setState({ status: "ready", project, timeline: timeline.data });
    })();
    return () => controller.abort();
  }, [workspace, scenario.projectId, scenario.timelineId]);

  return (
    <main className="mx-auto w-full max-w-5xl min-w-0 px-4 py-8 md:px-8">
      <p className="text-sm">
        <a href="/demo" className="text-paper underline underline-offset-4">
          All demo scenarios
        </a>
      </p>
      {state.status === "loading" ? (
        <>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">Opening sample project</h1>
          <progress aria-label="Opening sample project" className="mt-4 h-1 w-48 accent-accent" />
        </>
      ) : state.status === "error" ? (
        <>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">Sample project unavailable</h1>
          <p role="alert" className="mt-2 text-danger">
            {state.message}
          </p>
        </>
      ) : (
        <>
          <h1 className="overflow-anywhere mt-4 text-2xl font-semibold tracking-tight" dir="auto">
            {state.project.name}
          </h1>
          <p className="mt-2 max-w-prose text-muted">
            The demo editor is being built. This page confirms the sample workspace is loaded.
          </p>
          <dl className="mt-6 grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-muted">Scenario</dt>
            <dd>
              <ScenarioTitle scenario={scenario} />
            </dd>
            <dt className="text-muted">Sample timeline length</dt>
            <dd>{formatUs(state.timeline.timeline.composition.durationUs)}</dd>
            <dt className="text-muted">Tracks</dt>
            <dd>{state.timeline.timeline.tracks.length}</dd>
            <dt className="text-muted">Caption tracks</dt>
            <dd>{state.timeline.timeline.captionsV1?.length ?? 0}</dd>
            <dt className="text-muted">Data source</dt>
            <dd>{scenario.provenance.note}</dd>
          </dl>
        </>
      )}
    </main>
  );
}
