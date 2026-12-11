"use client";

import { browserProjectApi } from "../../../../presentation/browser-project-api";
import { ProjectScreen, type ProjectTab } from "../../../../presentation/project-screen";
import { AppShell } from "../../../../presentation/shell";
import { hashFileInWorker } from "../../../../presentation/upload-hash";

/** Client part of the live project routes: the protected shell plus the project page. */
export function LiveProjectRoute({
  projectId,
  tab,
  demoEditorHref,
}: {
  projectId: string;
  tab: ProjectTab;
  demoEditorHref: string | null;
}) {
  const path = tab === "media" ? `/projects/${projectId}` : `/projects/${projectId}/${tab}`;
  return (
    <AppShell currentPath={path}>
      <ProjectScreen
        projectId={projectId}
        api={browserProjectApi}
        hashFile={hashFileInWorker}
        initialTab={tab}
        demoEditorHref={demoEditorHref}
      />
    </AppShell>
  );
}
