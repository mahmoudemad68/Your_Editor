"use client";

import { browserProjectApi } from "../../../../../presentation/browser-project-api";
import { NewProjectWizard } from "../../../../../presentation/new-project";
import { AppShell } from "../../../../../presentation/shell";

/** New project wizard (Figma B/19–B/23). Only the name is sent to the Project API. */
export default function NewProjectPage() {
  return (
    <AppShell currentPath="/projects/new">
      <NewProjectWizard api={browserProjectApi} />
    </AppShell>
  );
}
