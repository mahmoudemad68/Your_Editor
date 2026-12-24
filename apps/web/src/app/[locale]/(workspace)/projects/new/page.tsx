"use client";

import { NewProjectWizard } from "../../../../../presentation/new-project";
import { AppShell } from "../../../../../presentation/shell";
import { hashFileInWorker } from "../../../../../presentation/upload-hash";

/** New project wizard: project, footage and the start of its first agent run. */
export default function NewProjectPage() {
  return (
    <AppShell currentPath="/projects/new">
      <NewProjectWizard hashFile={hashFileInWorker} />
    </AppShell>
  );
}
