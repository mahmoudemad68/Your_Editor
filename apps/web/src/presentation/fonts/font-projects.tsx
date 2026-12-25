"use client";

import { ArrowRight } from "lucide-react";
import type { ProjectApi } from "../../project-contract";
import { useCallback, useEffect, useState } from "react";
import { localizeWorkspaceMessage, projectName, useMessages } from "../i18n";
import { contentLanguage } from "../text/content-language";
import { Button } from "../ui/button";
import { EmptyState, ErrorState, Skeleton } from "../ui/surfaces";
import { useFontCopy } from "./copy";

/** The Fonts area of the workspace. Every font belongs to a project, so it lists the projects. */
export function FontProjects({ api }: { api: Pick<ProjectApi, "listProjects"> }) {
  const t = useMessages();
  const copy = useFontCopy();
  const [result, setResult] = useState<Awaited<ReturnType<ProjectApi["listProjects"]>> | null>(
    null,
  );
  const load = useCallback(async () => {
    setResult(null);
    setResult(await api.listProjects());
  }, [api]);
  useEffect(() => void load(), [load]);

  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <h1 className="text-latin-heading-1 font-bold tracking-tight">{copy.title}</h1>
      <p className="mt-ui-8 max-w-prose text-text-secondary">{copy.pickProject}</p>
      <div className="mt-ui-24 max-w-2xl">
        {result === null ? (
          <div aria-busy="true">
            <p role="status">{t.common.loading}</p>
            <Skeleton kind="list-row" className="mt-ui-8" />
          </div>
        ) : !result.ok ? (
          <div role="alert">
            <ErrorState
              context="projects"
              title={copy.loadFailed}
              description={localizeWorkspaceMessage(result.message, t.language)}
              action={
                <Button size="md" onClick={() => void load()}>
                  {t.common.retry}
                </Button>
              }
            />
          </div>
        ) : result.data.length === 0 ? (
          <EmptyState
            context="projects"
            title={copy.noProjects}
            description={copy.noProjectsBody}
            action={
              <Button asChild variant="primary" size="md">
                <a href="/projects/new">{copy.newProject}</a>
              </Button>
            }
          />
        ) : (
          <ul className="grid gap-ui-8">
            {result.data.map((project) => (
              <li key={project.id}>
                <a
                  href={`/projects/${encodeURIComponent(project.id)}/fonts`}
                  className="flex min-h-ui-44 min-w-0 items-center justify-between gap-ui-12 rounded-8 border border-border-default bg-surface px-ui-16 py-ui-8 hover:bg-surface-raised"
                >
                  <bdi
                    lang={contentLanguage(projectName(project.name, t))}
                    className="overflow-anywhere min-w-0 font-medium"
                  >
                    {projectName(project.name, t)}
                  </bdi>
                  <ArrowRight
                    aria-hidden="true"
                    size={16}
                    strokeWidth={1.5}
                    className="ui-mirror-rtl shrink-0"
                  />
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
