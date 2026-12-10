"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { ProjectRecord } from "../../project-contract";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import { AppShell } from "../shell";
import { Button } from "../ui/button";
import { ErrorState, Skeleton } from "../ui/surfaces";
import { useArabicMedia } from "../media/media-language";
import { ScenarioTitle } from "./scenario-title";
import { useWorkspace } from "./workspace-provider";

export const projectSectionBase = (id: string, demo: boolean) =>
  `${demo ? "/demo" : ""}/projects/${encodeURIComponent(id)}`;

export function ProjectSection({
  projectId,
  currentPath,
  section,
  scenario,
  children,
}: {
  projectId: string;
  currentPath: string;
  section: "media" | "runs";
  scenario?: DemoScenarioSummary | undefined;
  children: (project: ProjectRecord) => ReactNode;
}) {
  const { projects, mode } = useWorkspace();
  const arabic = useArabicMedia();
  const [project, setProject] = useState<ProjectRecord>();
  const [error, setError] = useState<string>();
  const [revision, reload] = useState(0);
  const demo = mode.kind === "demo";
  const base = projectSectionBase(projectId, demo);

  useEffect(() => {
    let active = true;
    setError(undefined);
    void projects
      .listProjects()
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          const found = result.data.find((item) => item.id === projectId);
          if (found) {
            setProject(found);
            return;
          }
        }
        setError(
          result.ok || result.status === 403 || result.status === 404
            ? "This project is not available."
            : result.message,
        );
      })
      .catch(() => {
        if (active) setError("The project could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [projects, projectId, revision]);

  const body = (
    <main className="mx-auto grid w-full max-w-7xl min-w-0 gap-ui-20 px-ui-16 py-ui-20 md:px-ui-24">
      <nav
        aria-label={arabic ? "المشروع" : "Project"}
        className="flex flex-wrap items-center gap-ui-8"
      >
        <Button asChild size="md" variant="ghost">
          <a href={demo ? "/demo" : base}>
            {demo ? "All demo scenarios" : arabic ? "نظرة عامة" : "Project overview"}
          </a>
        </Button>
        <Button asChild size="md" variant={section === "media" ? "secondary" : "ghost"}>
          <a href={`${base}/media`} aria-current={section === "media" ? "true" : undefined}>
            {arabic ? "الوسائط" : "Media"}
          </a>
        </Button>
        <Button asChild size="md" variant={section === "runs" ? "secondary" : "ghost"}>
          <a href={`${base}/runs`} aria-current={section === "runs" ? "true" : undefined}>
            {arabic ? "تشغيل الذكاء الاصطناعي" : "AI runs"}
          </a>
        </Button>
        <Button asChild size="md" variant="ghost">
          <a href={`${base}/editor`}>{arabic ? "المحرّر" : "Editor"}</a>
        </Button>
      </nav>
      {scenario && (
        <p className="ui-label text-text-secondary">
          Scenario <ScenarioTitle scenario={scenario} />
        </p>
      )}
      {project?.id === projectId ? (
        <>
          <p className="ui-label text-text-secondary">
            <bdi>{project.name}</bdi>
          </p>
          {children(project)}
        </>
      ) : error ? (
        <div role="alert">
          <ErrorState
            context="projects"
            title="Project unavailable"
            description={error}
            action={
              <Button size="md" onClick={() => reload((value) => value + 1)}>
                Retry
              </Button>
            }
          />
        </div>
      ) : (
        <div role="status">
          <span className="sr-only">Loading project…</span>
          <Skeleton kind="text-block" />
        </div>
      )}
    </main>
  );

  return demo ? body : <AppShell currentPath={currentPath}>{body}</AppShell>;
}
