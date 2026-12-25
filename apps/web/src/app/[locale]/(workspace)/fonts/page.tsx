"use client";

import { browserProjectApi } from "../../../../presentation/browser-project-api";
import { FontProjects } from "../../../../presentation/fonts/font-projects";
import { AppShell } from "../../../../presentation/shell";

export default function FontsPage() {
  return (
    <AppShell currentPath="/fonts">
      <FontProjects api={browserProjectApi} />
    </AppShell>
  );
}
