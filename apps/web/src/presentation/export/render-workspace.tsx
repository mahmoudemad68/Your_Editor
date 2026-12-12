"use client";

import Link from "../locale-link";
import { useEffect, useRef, useState } from "react";
import type { EditorTimeline } from "../../editor-contract";
import type { ProjectRecord } from "../../project-contract";
import { useMessages } from "../i18n";
import { Button } from "../ui/button";
import { useWorkspace } from "../workspace/workspace-provider";
import { exportCopy } from "./export-copy";
import { ExportFlow } from "./export-flow";
import type { ExportBlocker } from "./export-model";
import { RenderActivity } from "./render-activity";
import { RenderHistory } from "./render-history";

type SavedTimeline = {
  timeline: EditorTimeline | null;
  blockers: ExportBlocker[];
};

/** Export content for the Renders tab of an already-authorized project. */
export function RenderWorkspace({
  project,
  timelineId,
  jobId,
}: {
  project: ProjectRecord;
  timelineId?: string | undefined;
  jobId?: string | undefined;
}) {
  const workspace = useWorkspace();
  const demo = workspace.mode.kind === "demo";
  const t = useMessages();
  const locale = t.language;
  const copy = exportCopy(locale);
  const [savedTimeline, setSavedTimeline] = useState<SavedTimeline | null>(null);
  const [selected, setSelected] = useState(jobId);
  const [history, setHistory] = useState(!jobId);
  const [currentJobId, setCurrentJobId] = useState<string | undefined>();
  const historyFocus = useRef<HTMLDivElement>(null);
  const restoreHistoryFocus = useRef(false);
  const projectId = project.id;
  const root = demo ? `/demo/projects/${projectId}` : `/projects/${projectId}`;
  const historyHref = `${root}/renders`;
  const editorHref = `${root}/editor${timelineId ? `?timeline=${timelineId}` : ""}`;
  const canRender = project.role === "owner" || project.role === "editor";

  useEffect(() => {
    if (!timelineId) return;
    const controller = new AbortController();
    const { signal } = controller;

    async function load(id: string) {
      try {
        const [saved, media] = await Promise.all([
          workspace.editor.read(projectId, id, signal),
          workspace.media.listMedia(projectId, { signal }),
        ]);
        if (signal.aborted) return;
        const timeline =
          saved.ok && saved.data.timeline.projectId === projectId && saved.data.timeline.id === id
            ? saved.data
            : null;
        const blockers: ExportBlocker[] = [];
        if (timeline && !media.ok) blockers.push("checkMedia");
        if (timeline && media.ok) {
          const sources = new Set(
            timeline.timeline.tracks.flatMap(({ clips }) =>
              clips.flatMap(({ sourceId }) => (sourceId === null ? [] : [sourceId])),
            ),
          );
          const ready = new Set(
            media.data
              .filter(
                ({ inspectionStatus, validationStatus }) =>
                  inspectionStatus === "completed" && validationStatus === "validated",
              )
              .map(({ id }) => id),
          );
          if (Array.from(sources).some((source) => !ready.has(source)))
            blockers.push("missingMedia");
        }
        setSavedTimeline({ timeline, blockers });
      } catch {
        if (!signal.aborted) setSavedTimeline({ timeline: null, blockers: ["checkMedia"] });
      }
    }
    void load(timelineId);
    return () => controller.abort();
  }, [projectId, timelineId, workspace]);

  useEffect(() => {
    if (history && restoreHistoryFocus.current) {
      restoreHistoryFocus.current = false;
      historyFocus.current?.querySelector("h2")?.focus();
    }
  }, [history]);

  const showHistory = () => {
    restoreHistoryFocus.current = true;
    setSelected(undefined);
    setHistory(true);
  };

  return (
    <div className="min-w-0 pt-ui-8">
      <div ref={historyFocus} hidden={!history}>
        {history && (
          <RenderHistory
            projectId={projectId}
            locale={locale}
            unavailable={{
              title: t.project.rendersTitle,
              description: t.project.rendersBody,
            }}
            onSelect={(id) => {
              setSelected(id === currentJobId ? undefined : id);
              setHistory(false);
            }}
          />
        )}
      </div>
      {!demo && !timelineId && history && (
        <Button asChild size="md" className="mt-ui-16">
          <Link href={editorHref}>{copy.backEditor}</Link>
        </Button>
      )}
      {history && timelineId && !savedTimeline && (
        <p role="status" className="ui-body mt-ui-16">
          {copy.loadingProject}
        </p>
      )}
      {timelineId && savedTimeline && (
        <div className={history ? "mt-ui-16" : undefined}>
          <ExportFlow
            projectName={project.name}
            {...{ projectId, canRender, locale }}
            timeline={savedTimeline.timeline}
            blockers={savedTimeline.blockers}
            trigger={(open) => (
              <div hidden={!history}>
                <Button size="md" variant="primary" onClick={open}>
                  {copy.exportVideo}
                </Button>
              </div>
            )}
            renderActivity={(activity) => (
              <div hidden={history || Boolean(selected)}>{activity}</div>
            )}
            onRenderAccepted={(job) => {
              setSelected(undefined);
              setHistory(false);
              setCurrentJobId(job.jobId);
            }}
            onHistory={showHistory}
          />
          {currentJobId && history && (
            <Button size="md" variant="ghost" onClick={() => setHistory(false)}>
              {copy.activity}
            </Button>
          )}
        </div>
      )}
      {!history && selected && (
        <RenderActivity
          {...{ projectId, locale }}
          jobId={selected}
          projectName={project.name}
          canCancel={canRender}
          editorHref={editorHref}
          focusOnMount={!jobId}
          {...(jobId ? { historyHref } : { onHistory: showHistory })}
        />
      )}
    </div>
  );
}
