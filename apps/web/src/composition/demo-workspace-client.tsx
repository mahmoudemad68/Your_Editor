"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { DemoScenarioSummary, DemoWorkspaceMode } from "../contracts/workspace-mode";
import type { DemoStorage } from "../infrastructure/demo/runtime";
import { createDemoWorkspace, type DemoWorkspace } from "../infrastructure/demo/workspace";
import { DemoGlobalProject } from "../presentation/global/global-controls";
import { useMessages } from "../presentation/i18n";
import { RouteLoading } from "../presentation/global/route-loading";
import { useWorkspaceMode, WorkspaceProvider } from "../presentation/workspace/workspace-provider";

function browserDemoStorage(): DemoStorage | null {
  if (typeof window === "undefined") return null;
  // Read the legacy key inside the migration. A denied read aborts the transaction,
  // leaving the import eligible for a retry if browser storage becomes accessible.
  return {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: (key) => window.localStorage.removeItem(key),
  };
}

type DemoState =
  { status: "loading" } | { status: "ready"; capabilities: DemoWorkspace } | { status: "failed" };

const LoadingSampleProject = createContext<string | null>(null);

function DemoWorkspaceLoading() {
  const pathname = usePathname();
  const editor = pathname?.endsWith("/editor");
  return (
    <RouteLoading kind={editor ? "editor" : pathname?.includes("/projects/") ? "detail" : "list"} />
  );
}

/** Scenario and direct routes for the same fixture project share its visit and simulator. */
export function DemoSampleProjectHost({
  scenarios,
  children,
}: {
  scenarios: readonly Pick<DemoScenarioSummary, "projectId" | "scenarioId">[];
  children: ReactNode;
}) {
  const pathname = usePathname();
  const parts = pathname?.split("/");
  const directProject = parts?.[2] === "projects" ? parts[3] : undefined;
  const scenarioProject =
    parts?.[2] === "workspaces" && parts[4] === "projects" ? parts[5] : undefined;
  const sample = scenarios.find(
    ({ projectId, scenarioId }) =>
      projectId === directProject ||
      (projectId === scenarioProject && encodeURIComponent(scenarioId) === parts?.[3]),
  );
  return sample ? (
    <DemoWorkspaceBoundary key={sample.projectId} scenarioId={sample.scenarioId} shared>
      {children}
    </DemoWorkspaceBoundary>
  ) : (
    children
  );
}

/** Route-level fallback for demo workspaces that do not share a fixture project host. */
export function DemoWorkspaceClient({
  mode,
  children,
}: {
  mode: DemoWorkspaceMode;
  children: ReactNode;
}) {
  const parent = useWorkspaceMode();
  const loading = useContext(LoadingSampleProject);
  if (parent?.kind === "demo" && parent.scenarioId === mode.scenarioId) return children;
  if (loading === mode.scenarioId) return <DemoWorkspaceLoading />;
  return (
    <DemoWorkspaceBoundary key={mode.scenarioId} scenarioId={mode.scenarioId}>
      {children}
    </DemoWorkspaceBoundary>
  );
}

function DemoWorkspaceBoundary({
  scenarioId,
  shared = false,
  children,
}: {
  scenarioId: string;
  shared?: boolean;
  children: ReactNode;
}) {
  const t = useMessages();
  const [state, setState] = useState<DemoState>({ status: "loading" });
  useEffect(() => {
    const created = createDemoWorkspace(scenarioId, { storage: browserDemoStorage() });
    if (!created) {
      setState({ status: "failed" });
      return;
    }
    void created.mediaReady.then(() => {
      if (!created.runtime.disposed) setState({ status: "ready", capabilities: created });
    });
    return () => created.dispose();
  }, [scenarioId]);

  if (state.status === "ready")
    return (
      <WorkspaceProvider capabilities={state.capabilities}>
        <DemoGlobalProject.Provider value={state.capabilities.sampleProjectId}>
          {/* The editor mounts the global controls and offline state in its own project bar. */}
          {children}
        </DemoGlobalProject.Provider>
      </WorkspaceProvider>
    );
  if (state.status === "loading") {
    // Keep the server route's guard slot mounted while its workspace leaf shows loading.
    return shared ? (
      <LoadingSampleProject.Provider value={scenarioId}>{children}</LoadingSampleProject.Provider>
    ) : (
      <DemoWorkspaceLoading />
    );
  }
  return (
    <main className="min-w-0 px-4 py-10 md:px-8">
      <p role="alert" className="text-danger">
        {t.demo.workspaceLoadFailed}
      </p>
    </main>
  );
}
