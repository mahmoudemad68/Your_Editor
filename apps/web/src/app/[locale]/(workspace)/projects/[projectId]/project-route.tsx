"use client";

import { browserProjectApi } from "../../../../../presentation/browser-project-api";
import { browserFontApi } from "../../../../../presentation/fonts/font-api";
import { ProjectFonts } from "../../../../../presentation/fonts/project-fonts";
import { MediaDetail } from "../../../../../presentation/media/media-detail-page";
import { MediaPanel } from "../../../../../presentation/media/media-page";
import { RunPanel } from "../../../../../presentation/runs/run-pages";
import { RenderWorkspace } from "../../../../../presentation/export/render-workspace";
import { ProjectScreen, type ProjectTab } from "../../../../../presentation/project-screen";
import { AppShell } from "../../../../../presentation/shell";
import { hashFileInWorker } from "../../../../../presentation/upload-hash";

/** Client part of the live project routes: the protected shell plus the project page. */
export function LiveProjectRoute({
  projectId,
  tab,
  demoEditorHref,
  deepLink,
  mediaId,
  runId,
  renderJobId,
  renderTimelineId,
}: {
  projectId: string;
  tab: ProjectTab;
  demoEditorHref: string | null;
  deepLink?: string;
  mediaId?: string;
  runId?: string;
  renderJobId?: string;
  renderTimelineId?: string;
}) {
  const id = projectId.toLowerCase();
  const base = `/projects/${id}`;
  const path = deepLink ? `${base}/${deepLink}` : tab === "media" ? base : `${base}/${tab}`;
  return (
    <AppShell currentPath={path}>
      <ProjectScreen
        projectId={id}
        key={path}
        api={browserProjectApi}
        hashFile={hashFileInWorker}
        initialTab={tab}
        demoEditorHref={demoEditorHref}
        renderMedia={(project) =>
          mediaId ? (
            <MediaDetail key={mediaId} project={project} mediaId={mediaId} base={base} />
          ) : (
            <MediaPanel
              project={project}
              hashFile={hashFileInWorker}
              inlineUpload={path === base}
            />
          )
        }
        renderFonts={(project) => (
          <ProjectFonts project={project} api={browserFontApi} hashFile={hashFileInWorker} />
        )}
        runs={<RunPanel projectId={id} runId={runId?.toLowerCase()} />}
        renderRenders={(project) => (
          <RenderWorkspace
            key={`${project.id}:${renderJobId ?? ""}:${renderTimelineId ?? ""}`}
            project={project}
            jobId={renderJobId}
            timelineId={renderTimelineId}
          />
        )}
      />
    </AppShell>
  );
}
