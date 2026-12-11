"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { DemoWorkspaceMode } from "../contracts/workspace-mode";
import type { DemoStorage } from "../infrastructure/demo/runtime";
import { createDemoWorkspace, type DemoWorkspace } from "../infrastructure/demo/workspace";
import { DemoGlobalProject, GlobalControls } from "../presentation/global/global-controls";
import { OfflineBanner } from "../presentation/global/offline-banner";
import { RouteLoading } from "../presentation/global/route-loading";
import { useWorkspaceMode, WorkspaceProvider } from "../presentation/workspace/workspace-provider";

function browserDemoStorage(): DemoStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

type DemoState =
  { status: "loading" } | { status: "ready"; capabilities: DemoWorkspace } | { status: "failed" };

/**
 * Demo workspace boundary. The bundle is created after mount (browser storage is available) and
 * disposed — timers and subscriptions stopped — when the workspace unmounts.
 */
export function DemoWorkspaceClient({
  mode,
  children,
}: {
  mode: DemoWorkspaceMode;
  children: ReactNode;
}) {
  const parent = useWorkspaceMode();
  if (parent?.kind === "demo" && parent.scenarioId === mode.scenarioId) return children;
  return (
    <DemoWorkspaceBoundary key={mode.scenarioId} mode={mode}>
      {children}
    </DemoWorkspaceBoundary>
  );
}

function DemoWorkspaceBoundary({
  mode,
  children,
}: {
  mode: DemoWorkspaceMode;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const editor = pathname?.endsWith("/editor");
  const loadingKind = editor ? "editor" : pathname?.includes("/projects/") ? "detail" : "list";
  const [state, setState] = useState<DemoState>({ status: "loading" });
  useEffect(() => {
    const created = createDemoWorkspace(mode.scenarioId, { storage: browserDemoStorage() });
    setState(created ? { status: "ready", capabilities: created } : { status: "failed" });
    return () => created?.dispose();
  }, [mode.scenarioId]);

  if (state.status === "ready")
    return (
      <WorkspaceProvider capabilities={state.capabilities}>
        <DemoGlobalProject.Provider value={state.capabilities.sampleProjectId}>
          {editor && (
            <>
              <div className="flex justify-end gap-ui-4 border-b border-border-default bg-surface p-ui-8">
                <GlobalControls home={`/demo/workspaces/${encodeURIComponent(mode.scenarioId)}`} />
              </div>
              <OfflineBanner />
            </>
          )}
          {children}
        </DemoGlobalProject.Provider>
      </WorkspaceProvider>
    );
  if (state.status === "loading") return <RouteLoading kind={loadingKind} />;
  return (
    <main className="min-w-0 px-4 py-10 md:px-8">
      <p role="alert" className="text-danger">
        The sample workspace could not be loaded.
      </p>
    </main>
  );
}
