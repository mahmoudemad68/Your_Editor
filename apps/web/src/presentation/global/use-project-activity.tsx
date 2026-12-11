"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { JobEventStream } from "../../job-contract";
import { applyJobEvent, isActive, type ActivityItem } from "./activity";

const EMPTY: readonly ActivityItem[] = [];

/** One subscriber feeds both panels. The workspace stream owns the ref-counted connection. */
function useProjectActivity(projectId: string | undefined, stream: JobEventStream) {
  const [snapshot, setSnapshot] = useState<{ projectId: string; items: readonly ActivityItem[] }>();
  useEffect(() => {
    if (!projectId) {
      setSnapshot(undefined);
      return;
    }
    let mounted = true;
    const unsubscribe = stream.subscribe(projectId, {
      event(event) {
        if (!mounted) return;
        setSnapshot((previous) => ({
          projectId,
          items: applyJobEvent(
            previous?.projectId === projectId ? previous.items : EMPTY,
            projectId,
            event,
          ),
        }));
      },
      reconcile() {
        if (!mounted) return;
        // The stream has no replay or project-wide job snapshot. Drop stale active estimates.
        setSnapshot((previous) =>
          previous?.projectId === projectId
            ? {
                projectId,
                items: previous.items.filter((item) => !isActive(item)),
              }
            : previous,
        );
      },
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [projectId, stream]);
  return snapshot?.projectId === projectId ? (snapshot?.items ?? EMPTY) : EMPTY;
}

const ProjectActivityContext = createContext<{
  items: readonly ActivityItem[];
  track: (enabled: boolean) => void;
}>({ items: EMPTY, track: () => {} });

/** Lives in the workspace layout, above individual page shells and dialogs. */
export function ProjectActivityProvider({
  projectId,
  stream,
  children,
}: {
  projectId: string | undefined;
  stream: JobEventStream;
  children: ReactNode;
}) {
  const [tracking, setTracking] = useState(false);
  const items = useProjectActivity(tracking ? projectId : undefined, stream);
  return (
    <ProjectActivityContext.Provider value={{ items, track: setTracking }}>
      {children}
    </ProjectActivityContext.Provider>
  );
}

export function useWorkspaceActivity() {
  return useContext(ProjectActivityContext);
}
