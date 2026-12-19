"use client";
import { contentLanguage } from "../text/content-language";

import {
  ArrowRight,
  Film,
  Folder,
  History,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Palette,
  Type,
} from "lucide-react";
import Link from "../locale-link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import type { RunHistoryEntry } from "../../contracts/history-port";
import type { DemoScenarioSummary } from "../../contracts/workspace-mode";
import type { LibraryItem } from "../../media-library-contract";
import type { ApiResult } from "../../project-contract";
import { Dashboard } from "../dashboard";
import { DemoUpload, MediaPanel } from "../media/media-page";
import { MediaDetail } from "../media/media-detail-page";
import { RunPanel } from "../runs/run-pages";
import { RenderWorkspace } from "../export/render-workspace";
import { formatDate, useMessages, type Messages } from "../i18n";
import {
  CreativeDefaults,
  ProjectDetails,
  ProjectFrame,
  ProjectSettingsPanel,
  useProject,
  type ProjectTab,
} from "../project-screen";
import { ShellFrame, type ShellNavGroup } from "../shell";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScenarioTitle } from "./scenario-title";
import { displayTextOr } from "../text/display-text";
import { useWorkspace } from "./workspace-provider";

export function demoWorkspaceHref(scenarioId: string): string {
  return `/demo/workspaces/${encodeURIComponent(scenarioId)}`;
}

export function demoProjectHref(scenarioId: string, projectId: string): string {
  return `${demoWorkspaceHref(scenarioId)}/projects/${encodeURIComponent(projectId)}`;
}

function demoNavigation(
  scenario: DemoScenarioSummary,
  onDashboard: boolean,
  t: Messages,
): ShellNavGroup[] {
  const later = t.common.comingLater;
  return [
    {
      key: "workspace",
      label: t.shell.workspace,
      items: [
        {
          key: "projects",
          label: t.shell.projects,
          icon: Folder,
          href: demoWorkspaceHref(scenario.scenarioId),
          current: onDashboard,
          section: !onDashboard,
        },
        // No demo pages exist for these areas yet; they are listed, labelled and not links.
        { key: "assets", label: t.shell.assets, icon: ImageIcon, badge: later },
        { key: "fonts", label: t.shell.fonts, icon: Type, badge: later },
        { key: "components", label: t.shell.components, icon: Layers, badge: later },
        { key: "brand-kits", label: t.shell.brandKits, icon: Palette, badge: later },
      ],
    },
    {
      key: "demo",
      items: [{ key: "scenarios", label: t.shell.allScenarios, icon: LayoutGrid, href: "/demo" }],
    },
  ];
}

/** Shell for demo workspace pages. The (demo) layout already renders the persistent disclosure. */
export function DemoShell({
  scenario,
  onDashboard,
  children,
}: {
  scenario: DemoScenarioSummary;
  onDashboard: boolean;
  children: ReactNode;
}) {
  const t = useMessages();
  return (
    <ShellFrame
      brandHref={demoWorkspaceHref(scenario.scenarioId)}
      bannerLandmark={false}
      nav={demoNavigation(scenario, onDashboard, t)}
      topActions={<Badge tone="warning">{t.shell.demoChip}</Badge>}
      sidebarFooter={
        <a href="/" className="ui-label rounded-4 py-ui-4 underline underline-offset-2">
          {t.shell.leaveDemo}
        </a>
      }
    >
      {children}
    </ShellFrame>
  );
}

function ScenarioLabel({ scenario }: { scenario: DemoScenarioSummary }) {
  const t = useMessages();
  return (
    <span className="flex flex-wrap items-center gap-ui-8 text-sm">
      <Badge tone="warning">{t.shell.demoChip}</Badge>
      <span className="text-text-secondary">{t.shell.demoScenario}:</span>
      <span className="overflow-anywhere font-semibold">
        <ScenarioTitle scenario={scenario} />
      </span>
    </span>
  );
}

/** Demo dashboard (Figma B/12) over the scenario's demo project port. */
export function DemoDashboard({ scenario }: { scenario: DemoScenarioSummary }) {
  const workspace = useWorkspace();
  return (
    <DemoShell scenario={scenario} onDashboard>
      <Dashboard
        api={workspace.projects}
        projectHref={(project) => demoProjectHref(scenario.scenarioId, project.id)}
        onboardingHref={null}
        context={<ScenarioLabel scenario={scenario} />}
      />
    </DemoShell>
  );
}

/** Demo project page (Figma B/36, I/07) over the scenario's demo ports. */
export function DemoProject({
  scenario,
  projectId,
  initialTab = "media",
  mediaId,
  runId,
  prompts,
  renderJobId,
  urlTabs = false,
}: {
  scenario: DemoScenarioSummary;
  projectId: string;
  initialTab?: ProjectTab;
  mediaId?: string;
  runId?: string;
  prompts?: boolean;
  renderJobId?: string;
  urlTabs?: boolean;
}) {
  const t = useMessages();
  const workspace = useWorkspace();
  const { state, setState, load, recovery, rememberFocus } = useProject(
    workspace.projects,
    projectId,
  );
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (state.status === "ready") setNotice("");
  }, [state.status]);
  const requestedTab = useSearchParams()?.get("tab");
  const selectedTab =
    requestedTab === "media" ||
    requestedTab === "runs" ||
    requestedTab === "renders" ||
    requestedTab === "settings"
      ? requestedTab
      : initialTab;
  const sampleProject = projectId === scenario.projectId;
  const sampleBase = `/demo/projects/${encodeURIComponent(projectId)}`;
  return (
    <DemoShell scenario={scenario} onDashboard={false}>
      <ProjectFrame
        state={state}
        onRetry={() => void load()}
        projectsHref={demoWorkspaceHref(scenario.scenarioId)}
        signInHref={null}
        recovery={recovery}
        notice={notice}
      >
        {(project) => (
          <ProjectDetails
            project={project}
            initialTab={selectedTab}
            onTabChange={
              urlTabs
                ? (tab) => {
                    const url = new URL(window.location.href);
                    url.searchParams.set("tab", tab);
                    window.history.replaceState(null, "", url);
                  }
                : undefined
            }
            badge={<ScenarioLabel scenario={scenario} />}
            actions={
              sampleProject ? (
                <Button asChild variant="primary" size="lg">
                  <Link href={`/demo/projects/${encodeURIComponent(project.id)}/editor`}>
                    <ArrowRight
                      aria-hidden="true"
                      size={16}
                      strokeWidth={1.5}
                      className="ui-mirror-rtl"
                    />
                    {t.project.exploreDemo}
                  </Link>
                </Button>
              ) : (
                <p className="max-w-xs text-sm text-text-secondary">{t.demo.sampleEditorOnly}</p>
              )
            }
            media={
              sampleProject ? (
                mediaId ? (
                  <MediaDetail
                    key={mediaId}
                    project={project}
                    mediaId={mediaId}
                    base={sampleBase}
                  />
                ) : (
                  <MediaPanel project={project} />
                )
              ) : (
                <DemoMedia sampleProjectId={scenario.projectId} />
              )
            }
            runs={
              sampleProject ? (
                <RunPanel projectId={project.id} runId={runId} prompts={prompts} />
              ) : (
                <DemoRuns projectId={project.id} />
              )
            }
            renders={
              <RenderWorkspace
                project={project}
                jobId={renderJobId}
                timelineId={sampleProject ? scenario.timelineId : undefined}
              />
            }
            settings={
              <ProjectSettingsPanel
                key={project.id}
                project={project}
                api={workspace.projects}
                onRenamed={() => void load(true)}
                onDeleted={() => {
                  rememberFocus();
                  setNotice(t.demo.projectDeleted);
                  setState({ status: "missing" });
                }}
                defaults={<CreativeDefaults live={false} />}
              />
            }
          />
        )}
      </ProjectFrame>
    </DemoShell>
  );
}

function DemoMedia({ sampleProjectId }: { sampleProjectId: string }) {
  const t = useMessages();
  const [expanded, setExpanded] = useState(false);
  return (
    <section aria-labelledby="demo-media" className="grid gap-ui-12 pt-ui-8">
      <h2
        id="demo-media"
        className="flex flex-wrap items-center gap-ui-8 text-latin-heading-3 font-semibold"
      >
        {t.demo.mediaTitle}
        <Badge tone="warning">{t.shell.demoChip}</Badge>
      </h2>
      <p className="text-sm text-text-secondary">{t.demo.mediaBody}</p>
      <p>{t.demo.noMedia}</p>
      <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary className="ui-label w-fit min-h-ui-36 cursor-pointer rounded-4 py-ui-8 underline underline-offset-2">
          {t.demo.browseScenarioMedia}
        </summary>
        {expanded && <ScenarioMediaList key={sampleProjectId} projectId={sampleProjectId} />}
      </details>
    </section>
  );
}

function ScenarioMediaList({ projectId }: { projectId: string }) {
  const t = useMessages();
  const { media, demoMedia } = useWorkspace();
  const [result, setResult] = useState<ApiResult<readonly LibraryItem[]> | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useEffect(() => demoMedia?.subscribe(() => setRevision((value) => value + 1)), [demoMedia]);
  useEffect(() => {
    const controller = new AbortController();
    void media.listMedia(projectId, { signal: controller.signal }).then((next) => {
      if (!controller.signal.aborted) setResult(next);
    });
    return () => controller.abort();
  }, [media, projectId, revision]);
  return (
    <div className="mt-ui-8 grid gap-ui-12">
      {demoMedia && (
        <div>
          <DemoUpload api={demoMedia} projectId={projectId} onRefresh={reload} />
        </div>
      )}
      {result === null ? (
        <p role="status">{t.common.loading}</p>
      ) : !result.ok ? (
        <div>
          <p role="alert" className="text-status-danger-text">
            {t.demo.scenarioMediaError}
          </p>
          <Button
            className="mt-ui-8"
            onClick={() => {
              setResult(null);
              reload();
            }}
          >
            {t.common.retry}
          </Button>
        </div>
      ) : result.data.length === 0 ? (
        <p>{t.demo.noScenarioMedia}</p>
      ) : (
        <ul className="grid gap-ui-12 sm:grid-cols-2 xl:grid-cols-3">
          {result.data.map((item) => (
            <li
              key={item.id}
              className="flex min-w-0 items-center gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-12"
            >
              <span
                aria-hidden="true"
                className="grid size-ui-40 shrink-0 place-items-center rounded-6 bg-track-video-surface text-track-video-text"
              >
                <Film size={18} strokeWidth={1.5} />
              </span>
              <span className="min-w-0">
                <bdi
                  dir="auto"
                  lang={contentLanguage(displayTextOr(item.displayFilename ?? "", item.id))}
                  className="overflow-anywhere block font-semibold"
                >
                  {displayTextOr(item.displayFilename ?? "", item.id)}
                </bdi>
                <span className="ui-caption block text-text-secondary">
                  {formatDate(item.createdAt, t)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DemoRuns({ projectId }: { projectId: string }) {
  const t = useMessages();
  const workspace = useWorkspace();
  const [entries, setEntries] = useState<readonly RunHistoryEntry[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void workspace.history.listRuns(projectId, { signal: controller.signal }).then((outcome) => {
      if (!controller.signal.aborted) setEntries(outcome.kind === "success" ? outcome.data : []);
    });
    return () => controller.abort();
  }, [workspace, projectId]);
  return (
    <section
      aria-labelledby="demo-runs"
      className="mt-ui-8 grid max-w-2xl gap-ui-8 rounded-12 border border-border-default bg-surface p-ui-20"
    >
      <h2
        id="demo-runs"
        className="flex flex-wrap items-center gap-ui-8 text-latin-heading-3 font-semibold"
      >
        <History aria-hidden="true" size={20} strokeWidth={1.5} />
        {t.project.runsTitle}
        <Badge tone="warning">{t.shell.demoChip}</Badge>
      </h2>
      {entries === null ? (
        <p role="status">{t.common.loading}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-text-secondary">{t.demo.historyEmpty}</p>
      ) : (
        <ul className="grid gap-ui-8 text-sm">
          {entries.map((entry) => (
            <li key={entry.runId} className="flex flex-wrap gap-ui-8">
              <bdi
                dir="auto"
                lang={contentLanguage(
                  displayTextOr(
                    entry.summary,
                    t.language === "ar" ? "تشغيل بلا عنوان" : "Untitled run",
                  ),
                )}
                className="overflow-anywhere font-semibold"
              >
                {displayTextOr(
                  entry.summary,
                  t.language === "ar" ? "تشغيل بلا عنوان" : "Untitled run",
                )}
              </bdi>
              <span className="text-text-secondary">{entry.status}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
