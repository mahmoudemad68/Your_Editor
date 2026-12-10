"use client";

import { Download, Film, FolderOpen, Layers, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { EditorTimeline } from "../../editor-contract";
import type { ProjectRecord } from "../../project-contract";
import { productLabel } from "../product-label";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { useWorkspace } from "../workspace/workspace-provider";
import { exportCopy, type ExportLocale } from "./export-copy";
import { ExportFlow } from "./export-flow";
import { type ExportBlocker } from "./export-model";
import { RenderActivity } from "./render-activity";
import { RenderHistory } from "./render-history";

type ReadyProject = {
  project: ProjectRecord;
  timeline: EditorTimeline | null;
  blockers: ExportBlocker[];
};

function subscribeLanguage(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributeFilter: ["lang"] });
  return () => observer.disconnect();
}

function useExportLocale(defaultLocale: ExportLocale) {
  return useSyncExternalStore(
    subscribeLanguage,
    (): ExportLocale =>
      document.documentElement.lang.toLowerCase().split("-")[0] === "ar" ? "ar" : defaultLocale,
    () => defaultLocale,
  );
}

export function RenderWorkspace({
  projectId,
  timelineId,
  jobId,
  defaultLocale = "en",
}: {
  projectId: string;
  timelineId?: string;
  jobId?: string;
  defaultLocale?: ExportLocale;
}) {
  const workspace = useWorkspace();
  const demo = workspace.mode.kind === "demo";
  const locale = useExportLocale(defaultLocale);
  const copy = exportCopy(locale);
  const [loaded, setLoaded] = useState<ReadyProject | "unavailable" | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState(jobId);
  const [history, setHistory] = useState(!jobId);
  const [currentJobId, setCurrentJobId] = useState<string | undefined>();
  const historyFocus = useRef<HTMLDivElement>(null);
  const restoreHistoryFocus = useRef(false);
  const root = demo ? `/demo/projects/${projectId}` : `/projects/${projectId}`;
  const historyHref = `${root}/renders`;
  const editorHref = `${root}/editor${timelineId ? `?timeline=${timelineId}` : ""}`;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      try {
        const list = await workspace.projects.listProjects();
        if (signal.aborted) return;
        const project = list.ok && list.data.find((item) => item.id === projectId);
        if (!project) {
          setLoaded("unavailable");
          return;
        }
        if (!timelineId) {
          setLoaded({ project, timeline: null, blockers: [] });
          return;
        }
        const [saved, media] = await Promise.all([
          workspace.editor.read(projectId, timelineId, signal),
          workspace.media.listMedia(projectId, { signal }),
        ]);
        if (signal.aborted) return;
        const timeline =
          saved.ok &&
          saved.data.timeline.projectId === projectId &&
          saved.data.timeline.id === timelineId
            ? saved.data
            : null;
        const blockers: ExportBlocker[] = [];
        if (timeline && !media.ok) blockers.push("checkMedia");
        if (timeline && media.ok) {
          const sources = new Set(
            timeline.timeline.tracks.flatMap(({ clips }) =>
              clips.flatMap(({ sourceId }) => (sourceId === null ? [] : [sourceId])),
            ),
          );
          const ready = new Set(
            media.data
              .filter(
                ({ inspectionStatus, validationStatus }) =>
                  inspectionStatus === "completed" && validationStatus === "validated",
              )
              .map(({ id }) => id),
          );
          if (Array.from(sources).some((id) => !ready.has(id))) blockers.push("missingMedia");
        }
        setLoaded({ project, timeline, blockers });
      } catch {
        if (!signal.aborted) setLoaded("unavailable");
      }
    }
    void load();
    return () => controller.abort();
  }, [projectId, refresh, timelineId, workspace]);

  useEffect(() => {
    if (history && restoreHistoryFocus.current) {
      restoreHistoryFocus.current = false;
      historyFocus.current?.querySelector("h1")?.focus();
    }
  }, [history]);

  if (!loaded || loaded === "unavailable") {
    return (
      <main lang={locale} dir={locale === "ar" ? "rtl" : "ltr"} className="p-ui-24">
        <h1 className="text-2xl font-semibold">{copy.history}</h1>
        {!loaded ? (
          <p role="status" className="mt-ui-16">
            {copy.loadingProject}
          </p>
        ) : (
          <Banner className="mt-ui-16" variant="warning" title={copy.projectUnavailable}>
            <Button
              size="sm"
              className="mt-ui-8"
              onClick={() => {
                setLoaded(null);
                setRefresh((count) => count + 1);
              }}
            >
              {copy.tryAgain}
            </Button>
          </Banner>
        )}
      </main>
    );
  }

  const { project, timeline, blockers } = loaded;
  const canRender = project.role === "owner" || project.role === "editor";
  const showHistory = () => {
    restoreHistoryFocus.current = true;
    setSelected(undefined);
    setHistory(true);
  };

  return (
    <ExportLayout {...{ project, root, locale, demo, historyHref }}>
      <div ref={historyFocus} hidden={!history}>
        {history && (
          <RenderHistory
            projectId={projectId}
            locale={locale}
            onSelect={(id) => {
              setSelected(id === currentJobId ? undefined : id);
              setHistory(false);
            }}
          />
        )}
      </div>
      {!demo && !timelineId && history && (
        <Button asChild size="md" className="mt-ui-16">
          <Link href={editorHref}>{copy.backEditor}</Link>
        </Button>
      )}
      {timelineId && (
        <div className={history ? "mt-ui-16" : undefined}>
          <ExportFlow
            projectName={project.name}
            {...{ projectId, timeline, canRender, locale, blockers }}
            trigger={(open) => (
              <div hidden={!history}>
                <Button size="md" variant="primary" onClick={open}>
                  {copy.exportVideo}
                </Button>
              </div>
            )}
            renderActivity={(activity) => (
              <div hidden={history || Boolean(selected)}>{activity}</div>
            )}
            onRenderAccepted={(job) => {
              setSelected(undefined);
              setHistory(false);
              setCurrentJobId(job.jobId);
            }}
            headingLevel={1}
            onHistory={showHistory}
          />
          {currentJobId && history && (
            <Button size="md" variant="ghost" onClick={() => setHistory(false)}>
              {copy.activity}
            </Button>
          )}
        </div>
      )}
      {!history && selected && (
        <RenderActivity
          {...{ projectId, locale }}
          jobId={selected}
          projectName={project.name}
          canCancel={canRender}
          editorHref={editorHref}
          headingLevel={1}
          focusOnMount={!jobId}
          {...(jobId ? { historyHref } : { onHistory: showHistory })}
        />
      )}
    </ExportLayout>
  );
}

function ExportLayout({
  project,
  root,
  locale,
  demo,
  historyHref,
  children,
}: {
  project: ProjectRecord;
  root: string;
  locale: ExportLocale;
  demo: boolean;
  historyHref: string;
  children: ReactNode;
}) {
  const copy = exportCopy(locale);
  const Header = demo ? "nav" : "header";
  const destinations = [
    ...(!demo ? [{ label: copy.overview, href: root, Icon: FolderOpen }] : []),
    { label: copy.editor, href: `${root}/editor`, Icon: Layers },
    ...(!demo ? [{ label: copy.runs, href: `${root}/runs`, Icon: Sparkles }] : []),
    { label: copy.exports, href: historyHref, Icon: Download },
  ];
  return (
    <div
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
      className="min-h-dvh bg-bg text-text-primary"
    >
      <Header
        aria-label={demo ? copy.projects : undefined}
        className="flex min-h-[60px] flex-wrap items-center justify-between gap-ui-8 border-be border-line bg-surface px-ui-16 sm:px-ui-28"
      >
        <Link
          href={demo ? "/demo" : "/"}
          className="ui-label inline-flex min-h-ui-36 items-center gap-ui-8 rounded-6"
        >
          <Film size={20} aria-hidden="true" />
          {locale === "ar" ? "محرّر الفيديو" : productLabel()}
        </Link>
        <p className="ui-caption min-w-0 wrap-anywhere text-text-secondary">
          <bdi>{project.name}</bdi>
        </p>
      </Header>
      <div className="min-w-0 md:grid md:min-h-[calc(100dvh-60px)] md:grid-cols-[224px_minmax(0,1fr)]">
        <aside className="min-w-0 border-be border-line bg-surface p-ui-16 md:border-e md:border-be-0 md:pt-ui-28">
          <p className="ui-caption hidden font-semibold tracking-wide text-text-secondary uppercase md:block">
            {copy.project}
          </p>
          <p className="mt-ui-8 hidden font-semibold break-words md:block">
            <bdi>{project.name}</bdi>
          </p>
          <nav
            aria-label={copy.project}
            className="flex flex-wrap gap-ui-4 md:mt-ui-12 md:grid md:gap-ui-8 md:border-bs md:border-line md:pt-ui-8"
          >
            {destinations.map(({ href, label, Icon }) => (
              <Link
                key={href}
                aria-current={href === historyHref ? "page" : undefined}
                href={href}
                className="ui-label flex min-h-ui-36 items-center gap-ui-8 rounded-6 border border-transparent px-ui-8 hover:bg-surface-sunken aria-[current=page]:border-border-focus aria-[current=page]:bg-status-info-surface aria-[current=page]:text-status-info-text"
              >
                <Icon size={18} aria-hidden="true" />
                {label}
              </Link>
            ))}
          </nav>
        </aside>
        <main className="min-w-0 px-ui-16 py-ui-24 sm:p-ui-40">{children}</main>
      </div>
    </div>
  );
}
