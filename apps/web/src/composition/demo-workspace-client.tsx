"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { WorkspaceCapabilities } from "../contracts/capabilities";
import type { DemoWorkspaceMode } from "../contracts/workspace-mode";
import type { DemoStorage } from "../infrastructure/demo/runtime";
import { createDemoWorkspace } from "../infrastructure/demo/workspace";
import { useWorkspaceMode, WorkspaceProvider } from "../presentation/workspace/workspace-provider";

function browserDemoStorage(): DemoStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

type DemoState =
  | { status: "loading" }
  | { status: "ready"; capabilities: WorkspaceCapabilities }
  | { status: "failed" };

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
  const [state, setState] = useState<DemoState>({ status: "loading" });
  useEffect(() => {
    const created = createDemoWorkspace(mode.scenarioId, { storage: browserDemoStorage() });
    setState(created ? { status: "ready", capabilities: created } : { status: "failed" });
    return () => created?.dispose();
  }, [mode.scenarioId]);

  if (state.status === "ready")
    return <WorkspaceProvider capabilities={state.capabilities}>{children}</WorkspaceProvider>;
  return (
    <main className="min-w-0 px-4 py-10 md:px-8">
      {state.status === "loading" ? (
        <progress aria-label="Loading sample workspace" className="h-1 w-48 accent-accent" />
      ) : (
        <p role="alert" className="text-danger">
          The sample workspace could not be loaded.
        </p>
      )}
    </main>
  );
}
