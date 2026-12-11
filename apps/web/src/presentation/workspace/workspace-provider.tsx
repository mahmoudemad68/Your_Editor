"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, type ReactNode } from "react";
import type { WorkspaceCapabilities } from "../../contracts/capabilities";
import type { WorkspaceMode } from "../../contracts/workspace-mode";
import { ProjectActivityProvider } from "../global/use-project-activity";
import { projectScope } from "../global/workspace-access";

const WorkspaceContext = createContext<WorkspaceCapabilities | null>(null);

/**
 * Supplies a constructed capability bundle to a workspace. Presentation consumes the interfaces
 * only; it cannot tell how they are implemented and cannot construct or switch adapters.
 */
export function WorkspaceProvider({
  capabilities,
  children,
}: {
  capabilities: WorkspaceCapabilities;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const projectId = pathname ? projectScope(pathname, capabilities.mode)?.id : undefined;
  return (
    <WorkspaceContext.Provider value={capabilities}>
      <ProjectActivityProvider
        key={projectId}
        projectId={projectId}
        stream={capabilities.jobEvents}
      >
        {children}
      </ProjectActivityProvider>
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceCapabilities {
  const capabilities = useContext(WorkspaceContext);
  if (!capabilities) throw new Error("useWorkspace must be used inside a WorkspaceProvider.");
  return capabilities;
}

/** Mode of the enclosing workspace, or null outside one. */
export function useWorkspaceMode(): WorkspaceMode | null {
  return useContext(WorkspaceContext)?.mode ?? null;
}

/** The enclosing workspace's capabilities, or null outside one (for example in isolated tests). */
export function useOptionalWorkspace(): WorkspaceCapabilities | null {
  return useContext(WorkspaceContext);
}
