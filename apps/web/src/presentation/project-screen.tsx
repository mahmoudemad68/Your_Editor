"use client";
import { localizeWorkspaceMessage } from "./i18n";
import { contentLanguage } from "./text/content-language";

import { ArrowLeft, ArrowRight, CircleAlert, History, Lock, LogIn, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ProjectApi, ProjectRecord } from "../project-contract";
import { autoDir, formatDate, projectName, isoDate, roleLabel, useMessages } from "./i18n";
import { MediaWorkspace } from "./media-upload";
import { MediaLibrary } from "./media-library";
import type { HashOptions } from "./sha256-file";
import type { SignedPutRequest, SignedPutResult } from "./signed-upload";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { useFocusRecovery } from "./ui/use-focus-recovery";
import { Dialog } from "./ui/dialog";
import { Select } from "./ui/fields";
import { Breadcrumb, Skeleton } from "./ui/surfaces";
import { Switch } from "./ui/choices";
import { Tabs } from "./ui/tabs";

export type ProjectTab = "media" | "fonts" | "runs" | "renders" | "settings";

type ScreenState =
  | { status: "loading" }
  | { status: "unauthorized" }
  | { status: "missing" }
  | { status: "error"; message: string }
  | { status: "ready"; project: ProjectRecord };

/** Status codes that must not reveal whether a project exists (revoked, foreign or unknown). */
function isUnavailable(result: { status: number }): boolean {
  return result.status === 403 || result.status === 404;
}

/**
 * Loads one project from the caller's project list (there is no get-by-id route) and tells the
 * screen whether it is ready, unavailable (unknown, revoked or foreign — the same copy for all),
 * unauthenticated or failed.
 */
export function useProject(api: ProjectApi, projectId: string) {
  const t = useMessages();
  const [state, setState] = useState<ScreenState>({ status: "loading" });
  const recovery = useRef<HTMLAnchorElement>(null);
  const rememberFocus = useFocusRecovery(recovery);
  const latest = useRef(0);
  const load = useCallback(
    async (background = false) => {
      const request = ++latest.current;
      if (!background) setState({ status: "loading" });
      const result = await api.listProjects();
      if (request !== latest.current) return;
      if (background) rememberFocus();
      if (!result.ok) {
        setState(
          result.status === 401
            ? { status: "unauthorized" }
            : isUnavailable(result)
              ? { status: "missing" }
              : {
                  status: "error",
                  message: api.subscribe ? t.demo.projectLoadFailed : result.message,
                },
        );
        return;
      }
      const project = result.data.find((item) => item.id === projectId);
      setState(project === undefined ? { status: "missing" } : { status: "ready", project });
    },
    [api, projectId, rememberFocus, t.demo.projectLoadFailed],
  );
  useEffect(() => {
    void load();
    const unsubscribe = api.subscribe?.(() => void load(true));
    return () => {
      latest.current += 1;
      unsubscribe?.();
    };
  }, [api, load]);
  return { state, setState, load, recovery, rememberFocus };
}

/** Live project page (Figma B/24–B/40). */
export function ProjectScreen({
  projectId,
  api,
  hashFile,
  putObject,
  initialTab = "media",
  demoEditorHref = null,
  renderMedia,
  renderFonts,
  runs,
  renderRenders,
}: {
  projectId: string;
  api: ProjectApi;
  hashFile?: (file: Blob, options?: HashOptions) => Promise<string>;
  putObject?: (request: SignedPutRequest) => Promise<SignedPutResult>;
  initialTab?: ProjectTab;
  /** Shown as "Explore editor demo" only when the server enabled the demo. */
  demoEditorHref?: string | null;
  renderMedia?: (project: ProjectRecord) => ReactNode;
  /** Without it, as in the demo, the project has no Fonts tab. */
  renderFonts?: (project: ProjectRecord) => ReactNode;
  runs?: ReactNode;
  renderRenders?: (project: ProjectRecord) => ReactNode;
}) {
  const t = useMessages();
  const { state, setState, load } = useProject(api, projectId);
  const [libraryRevision, setLibraryRevision] = useState(0);
  const uploaded = useCallback(() => setLibraryRevision((revision) => revision + 1), []);

  return (
    <ProjectFrame
      state={state}
      onRetry={() => void load()}
      projectsHref="/"
      signInHref={`/sign-in?returnTo=${encodeURIComponent(`/projects/${projectId}`)}`}
    >
      {(project) => (
        <ProjectDetails
          project={project}
          initialTab={initialTab}
          actions={
            <>
              <Button asChild variant="primary" size="lg">
                <a href={`/projects/${encodeURIComponent(project.id)}/editor`}>
                  <ArrowRight
                    aria-hidden="true"
                    size={16}
                    strokeWidth={1.5}
                    className="ui-mirror-rtl"
                  />
                  {t.project.openEditor}
                </a>
              </Button>
              {demoEditorHref ? (
                <Button asChild variant="ghost" size="lg">
                  <a href={demoEditorHref}>{t.project.exploreDemo}</a>
                </Button>
              ) : null}
            </>
          }
          media={
            renderMedia ? (
              renderMedia(project)
            ) : (
              <>
                <MediaWorkspace
                  project={project}
                  api={api}
                  onUploaded={uploaded}
                  {...(hashFile === undefined ? {} : { hashFile })}
                  {...(putObject === undefined ? {} : { putObject })}
                />
                <MediaLibrary projectId={project.id} refreshToken={libraryRevision} />
              </>
            )
          }
          fonts={renderFonts?.(project)}
          runs={runs}
          renders={renderRenders?.(project)}
          settings={
            <ProjectSettingsPanel
              project={project}
              api={api}
              onRenamed={(renamed) => setState({ status: "ready", project: renamed })}
              onDeleted={() => window.location.assign("/")}
              defaults={<CreativeDefaults live />}
            />
          }
        />
      )}
    </ProjectFrame>
  );
}

/** Breadcrumb plus the loading, unavailable, unauthenticated and error states of a project page. */
export function ProjectFrame({
  state,
  onRetry,
  projectsHref,
  signInHref,
  recovery,
  notice,
  children,
}: {
  state: ScreenState;
  onRetry: () => void;
  projectsHref: string;
  signInHref: string | null;
  recovery?: React.Ref<HTMLAnchorElement>;
  notice?: string;
  children: (project: ProjectRecord) => ReactNode;
}) {
  const t = useMessages();
  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      {state.status === "ready" ? (
        <Breadcrumb
          label={t.project.breadcrumb}
          items={[
            { label: t.shell.projects, href: projectsHref },
            {
              label: (
                <bdi dir="auto" lang={contentLanguage(projectName(state.project.name, t))}>
                  {projectName(state.project.name, t)}
                </bdi>
              ),
            },
          ]}
        />
      ) : (
        <a
          className="ui-label inline-flex min-h-ui-24 items-center gap-ui-4 rounded-4 text-text-secondary underline underline-offset-2"
          href={projectsHref}
          ref={recovery}
        >
          <ArrowLeft aria-hidden="true" size={14} strokeWidth={1.5} className="ui-mirror-rtl" />
          {t.project.backToProjects}
        </a>
      )}
      {notice !== undefined && (
        <p role="status" className={notice ? "mt-ui-12 text-status-success-text" : "sr-only"}>
          {notice}
        </p>
      )}
      {state.status === "loading" ? (
        <div className="mt-ui-24" aria-busy="true">
          <p role="status">{t.project.loading}</p>
          <div aria-hidden="true" className="mt-ui-16 grid gap-ui-12 md:grid-cols-3">
            <Skeleton kind="text-block" />
            <Skeleton kind="card" />
            <Skeleton kind="card" />
          </div>
        </div>
      ) : null}
      {state.status === "unauthorized" ? (
        <StateSection
          icon={LogIn}
          title={t.project.unauthorizedTitle}
          body={t.project.unauthorizedBody}
        >
          {signInHref ? (
            <Button asChild variant="primary" size="md">
              <a href={signInHref}>{t.project.signInAgain}</a>
            </Button>
          ) : null}
        </StateSection>
      ) : null}
      {state.status === "error" ? (
        <StateSection
          icon={CircleAlert}
          tone="error"
          title={t.project.errorTitle}
          body={
            <bdi
              dir="auto"
              lang={contentLanguage(localizeWorkspaceMessage(state.message, t.language))}
            >
              {localizeWorkspaceMessage(state.message, t.language)}
            </bdi>
          }
        >
          <Button size="md" onClick={onRetry}>
            {t.common.retry}
          </Button>
        </StateSection>
      ) : null}
      {state.status === "missing" ? (
        <StateSection
          icon={Lock}
          title={t.project.unavailableTitle}
          body={t.project.unavailableBody}
        >
          <Button asChild variant="secondary" size="md">
            <a href={projectsHref}>{t.project.backToProjects}</a>
          </Button>
        </StateSection>
      ) : null}
      {state.status === "ready" ? children(state.project) : null}
    </main>
  );
}

function StateSection({
  icon: Icon,
  tone = "neutral",
  title,
  body,
  children,
}: {
  icon: typeof Lock;
  tone?: "neutral" | "error";
  title: string;
  body: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="mt-ui-24 grid min-w-0 max-w-2xl gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-24">
      <span
        className={
          tone === "error"
            ? "grid size-ui-44 place-items-center rounded-12 bg-status-danger-surface text-status-danger-text"
            : "grid size-ui-44 place-items-center rounded-12 bg-surface-raised text-text-secondary"
        }
      >
        <Icon aria-hidden="true" size={20} strokeWidth={1.5} />
      </span>
      <h1 className="text-latin-heading-2 font-semibold">{title}</h1>
      <p className="overflow-anywhere text-sm text-text-secondary">{body}</p>
      {children ? <div className="flex flex-wrap gap-ui-8">{children}</div> : null}
    </section>
  );
}

/** Header, actions and the Media / Fonts / Runs / Renders / Settings tabs of a loaded project. */
export function ProjectDetails({
  project,
  initialTab,
  actions,
  media,
  fonts,
  runs,
  renders,
  settings,
  badge,
  onTabChange,
}: {
  project: ProjectRecord;
  initialTab: ProjectTab;
  actions: ReactNode;
  media: ReactNode;
  fonts?: ReactNode;
  runs?: ReactNode;
  renders?: ReactNode;
  settings: ReactNode;
  badge?: ReactNode;
  onTabChange?: (tab: ProjectTab) => void;
}) {
  const t = useMessages();
  const [visited, setVisited] = useState(() => new Set<string>([initialTab]));
  useEffect(() => {
    setVisited((previous) =>
      previous.has(initialTab) ? previous : new Set([...previous, initialTab]),
    );
  }, [initialTab]);

  return (
    <>
      <div className="mt-ui-16 flex min-w-0 flex-wrap items-start justify-between gap-ui-16">
        <div className="min-w-0">
          <h1 className="min-w-0 overflow-anywhere text-latin-heading-1 font-bold tracking-tight">
            <bdi
              dir="auto"
              lang={contentLanguage(projectName(project.name, t))}
              className="overflow-anywhere"
            >
              {projectName(project.name, t)}
            </bdi>
          </h1>
          <p className="mt-ui-8 flex flex-wrap items-center gap-ui-8 text-sm text-text-secondary">
            <Badge tone={project.role === "owner" ? "warning" : "info"}>
              {roleLabel(project.role, t)}
            </Badge>
            <time dateTime={isoDate(project.createdAt)}>
              {t.project.created(formatDate(project.createdAt, t))}
            </time>
            <span aria-hidden="true">·</span>
            <time dateTime={isoDate(project.updatedAt)}>
              {t.project.updated(formatDate(project.updatedAt, t))}
            </time>
            {badge}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-ui-8">{actions}</div>
      </div>
      <Tabs
        className="mt-ui-24"
        label={t.project.tabsLabel}
        defaultValue={initialTab}
        value={onTabChange ? initialTab : undefined}
        onValueChange={(value) => {
          setVisited((previous) =>
            previous.has(value) ? previous : new Set([...previous, value]),
          );
          onTabChange?.(value as ProjectTab);
        }}
        options={[
          {
            value: "media",
            label: t.project.media,
            panel: (
              <div className="pt-ui-8">
                {visited.has("media") || initialTab === "media" ? media : null}
              </div>
            ),
          },
          ...(fonts
            ? [
                {
                  value: "fonts",
                  label: t.shell.fonts,
                  panel: visited.has("fonts") || initialTab === "fonts" ? fonts : null,
                },
              ]
            : []),
          {
            value: "runs",
            label: t.project.runs,
            panel:
              visited.has("runs") || initialTab === "runs"
                ? (runs ?? (
                    <Unavailable
                      icon={History}
                      title={t.project.runsTitle}
                      body={t.project.runsBody}
                    />
                  ))
                : null,
          },
          {
            value: "renders",
            label: t.project.renders,
            panel: renders ?? (
              <Unavailable
                icon={History}
                title={t.project.rendersTitle}
                body={t.project.rendersBody}
              />
            ),
          },
          { value: "settings", label: t.project.settings, panel: settings },
        ]}
      />
    </>
  );
}

function Unavailable({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof History;
  title: string;
  body: string;
}) {
  const t = useMessages();
  return (
    <section className="mt-ui-8 grid max-w-2xl gap-ui-8 rounded-12 border border-border-default bg-surface p-ui-20">
      <h2 className="flex flex-wrap items-center gap-ui-8 text-latin-heading-3 font-semibold">
        <Icon aria-hidden="true" size={20} strokeWidth={1.5} />
        {title}
        <Badge tone="neutral">{t.common.notAvailableYet}</Badge>
      </h2>
      <p className="text-sm text-text-secondary">{body}</p>
    </section>
  );
}

const inputClass =
  "ui-body mt-ui-4 block min-h-ui-36 w-full min-w-0 rounded-6 border border-border-strong bg-surface-sunken px-ui-12 text-start text-text-primary read-only:border-border-default read-only:text-text-secondary aria-invalid:border-status-danger-text";

/**
 * Project settings tab (Figma B/28, B/37–B/40, I/04–I/07). Rename is offered to Owner and Editor
 * and delete to Owner, as the server-provided role says; the Project API authorizes both again.
 */
export function ProjectSettingsPanel({
  project,
  api,
  onRenamed,
  onDeleted,
  defaults,
}: {
  project: ProjectRecord;
  api: ProjectApi;
  onRenamed: (project: ProjectRecord) => void;
  onDeleted: () => void;
  defaults: ReactNode;
}) {
  const t = useMessages();
  const canRename = project.role === "owner" || project.role === "editor";
  const canDelete = project.role === "owner";
  const [{ saved, draft: name }, setName] = useState({
    saved: project.name,
    draft: project.name,
  });
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const deleteTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setName((current) => ({
      saved: project.name,
      draft: api.subscribe && current.draft !== current.saved ? current.draft : project.name,
    }));
  }, [api.subscribe, project.name]);

  async function rename(): Promise<void> {
    if (saving) return;
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setFeedback({ tone: "error", text: t.project.renameRequired });
      document.getElementById("project-rename")?.focus();
      return;
    }
    if (!api.subscribe && trimmed === project.name) {
      setFeedback({ tone: "error", text: t.project.unchanged });
      return;
    }
    setSaving(true);
    setFeedback(null);
    const result = await api.renameProject(project.id, trimmed);
    setSaving(false);
    if (!result.ok) {
      setFeedback({
        tone: "error",
        text: api.subscribe
          ? result.status === 404
            ? t.demo.projectGone
            : result.status === 400
              ? t.demo.projectInvalidName
              : t.demo.projectSaveFailed
          : localizeWorkspaceMessage(result.message, t.language),
      });
      return;
    }
    if (api.subscribe) {
      setName((current) => {
        const committed = current.saved === saved ? result.data.name : current.saved;
        return { saved: committed, draft: current.draft === name ? committed : current.draft };
      });
    }
    setFeedback(
      "unchanged" in result
        ? { tone: "error", text: t.project.unchanged }
        : { tone: "success", text: t.project.renamed },
    );
    onRenamed(result.data);
  }

  return (
    <div className="grid max-w-3xl gap-ui-16 pt-ui-8">
      <section
        aria-labelledby="settings-name"
        className="rounded-12 border border-border-default bg-surface p-ui-20"
      >
        <h2 id="settings-name" className="text-latin-heading-3 font-semibold">
          {t.project.nameSection}
        </h2>
        <form
          noValidate
          className="mt-ui-12"
          onSubmit={(event) => {
            event.preventDefault();
            if (canRename) void rename();
          }}
        >
          <label htmlFor="project-rename" className="ui-label block">
            {t.dashboard.nameLabel}
          </label>
          <input
            id="project-rename"
            value={name}
            dir={autoDir(name)}
            readOnly={!canRename}
            onChange={(event) => {
              const draft = event.target.value;
              setName((current) => ({ ...current, draft }));
            }}
            autoComplete="off"
            aria-invalid={feedback?.tone === "error"}
            aria-describedby="project-rename-help"
            className={inputClass}
          />
          <p id="project-rename-help" className="ui-caption mt-ui-4 text-text-secondary">
            {canRename ? t.project.nameHelp : t.project.nameReadOnly}
          </p>
          {api.subscribe && (
            <p
              role="status"
              className={
                feedback?.tone === "success"
                  ? "mt-ui-8 text-sm text-status-success-text"
                  : "sr-only"
              }
            >
              {feedback?.tone === "success" ? feedback.text : ""}
            </p>
          )}
          <div aria-live={api.subscribe ? undefined : "polite"}>
            {feedback && (!api.subscribe || feedback.tone === "error") ? (
              <p
                role={feedback.tone === "error" ? "alert" : "status"}
                className={
                  feedback.tone === "error"
                    ? "overflow-anywhere mt-ui-8 text-sm text-status-danger-text"
                    : "mt-ui-8 text-sm text-status-success-text"
                }
              >
                <bdi dir="auto" lang={contentLanguage(feedback.text)}>
                  {feedback.text}
                </bdi>
              </p>
            ) : null}
          </div>
          {canRename ? (
            <Button
              type="submit"
              variant="primary"
              size="md"
              className="mt-ui-12"
              loading={!api.subscribe && saving}
              aria-disabled={(api.subscribe && saving) || undefined}
            >
              {saving ? t.common.saving : t.project.rename}
            </Button>
          ) : null}
        </form>
      </section>
      {defaults}
      <section
        aria-labelledby="settings-members"
        className="rounded-12 border border-border-default bg-surface p-ui-20"
      >
        <h2
          id="settings-members"
          className="flex flex-wrap items-center gap-ui-8 text-latin-heading-3 font-semibold"
        >
          <Users aria-hidden="true" size={20} strokeWidth={1.5} />
          {t.project.membersSection}
          <Badge tone="neutral">{t.common.notAvailableYet}</Badge>
        </h2>
        <p className="mt-ui-8 text-sm text-text-secondary">{t.project.membersBody}</p>
        <dl className="mt-ui-12 flex flex-wrap gap-ui-8 text-sm">
          <dt className="text-text-secondary">{t.project.yourRole}:</dt>
          <dd className="font-semibold">{roleLabel(project.role, t)}</dd>
        </dl>
      </section>
      {canDelete ? (
        <section
          aria-labelledby="settings-danger"
          className="rounded-12 border border-status-danger-text bg-surface p-ui-20"
        >
          <h2
            id="settings-danger"
            className="text-latin-heading-3 font-semibold text-status-danger-text"
          >
            {t.project.dangerSection}
          </h2>
          <p className="mt-ui-8 text-sm text-text-secondary">{t.project.dangerBody}</p>
          <Button
            ref={deleteTrigger}
            variant="danger"
            size="md"
            className="mt-ui-12"
            onClick={() => setConfirming(true)}
          >
            {t.project.deleteProject}
          </Button>
          <DeleteNamedProject
            project={project}
            api={api}
            open={confirming}
            onOpenChange={setConfirming}
            restoreFocus={() => deleteTrigger.current?.focus()}
            onDeleted={onDeleted}
          />
        </section>
      ) : null}
    </div>
  );
}

/** Destructive confirmation that names the project (Figma B/39). */
export function DeleteNamedProject({
  project,
  api,
  open,
  onOpenChange,
  restoreFocus,
  onDeleted,
}: {
  project: ProjectRecord;
  api: ProjectApi;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocus: () => void;
  onDeleted: () => void;
}) {
  const t = useMessages();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (error !== null) confirmRef.current?.focus();
  }, [error]);

  async function confirm() {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await api.deleteProject(project.id);
    setPending(false);
    if (!result.ok) {
      setError(
        api.subscribe
          ? result.status === 404
            ? t.demo.projectGone
            : t.demo.projectSaveFailed
          : localizeWorkspaceMessage(result.message, t.language),
      );
      return;
    }
    onOpenChange(false);
    onDeleted();
  }

  return (
    <Dialog
      open={open}
      variant="destructive"
      closeLabel={t.common.close}
      onOpenChange={(next) => {
        if (!pending) {
          setError(null);
          onOpenChange(next);
        }
      }}
      title={t.project.deleteTitle(projectName(project.name, t))}
      description={t.project.deleteBody(projectName(project.name, t))}
      restoreFocus={restoreFocus}
    >
      {error ? (
        <p role="alert" className="overflow-anywhere text-sm text-status-danger-text">
          {error}
        </p>
      ) : null}
      <div className="mt-ui-16 flex flex-wrap justify-end gap-ui-8">
        <Button
          variant="secondary"
          size="md"
          disabled={!api.subscribe && pending}
          aria-disabled={(api.subscribe && pending) || undefined}
          onClick={() => {
            if (!pending) onOpenChange(false);
          }}
        >
          {t.common.cancel}
        </Button>
        <Button
          ref={confirmRef}
          variant="danger"
          size="md"
          disabled={!api.subscribe && pending}
          aria-disabled={(api.subscribe && pending) || undefined}
          onClick={() => void confirm()}
        >
          {pending ? t.project.deleting : t.project.deleteConfirm}
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * Creative defaults (preset, duration, language, captions). The live workspace cannot save them,
 * so in live mode the controls are read-only and labelled demo-only; the demo shows sample values
 * that are not persisted either.
 */
export function CreativeDefaults({ live, sample }: { live: boolean; sample?: CreativeSample }) {
  const t = useMessages();
  const values = sample ?? DEFAULT_SAMPLE;
  return (
    <section
      aria-labelledby="settings-defaults"
      className="rounded-12 border border-border-default bg-surface p-ui-20"
    >
      <h2
        id="settings-defaults"
        className="flex flex-wrap items-center gap-ui-8 text-latin-heading-3 font-semibold"
      >
        {t.project.defaultsSection}
        <Badge tone="warning">{t.common.demoOnly}</Badge>
      </h2>
      <p className="mt-ui-8 text-sm text-text-secondary">{t.project.defaultsBody}</p>
      <fieldset disabled={live} className="mt-ui-12 grid gap-ui-12 md:grid-cols-2">
        <legend className="sr-only">
          {t.project.defaultsSection} — {live ? t.common.demoOnly : t.project.previewOnly}
        </legend>
        <Select label={t.project.preset} defaultValue={values.preset}>
          <option value="reels">Reels 9:16</option>
          <option value="shorts">Shorts 9:16</option>
          <option value="landscape">{t.boundary.landscapeAspect}</option>
        </Select>
        <Select label={t.project.duration} defaultValue={values.duration}>
          {[30, 45, 60].map((seconds) => (
            <option key={seconds} value={String(seconds)}>
              {t.project.seconds(seconds)}
            </option>
          ))}
        </Select>
        <Select label={t.project.contentLanguage} defaultValue={values.language}>
          <option value="en">English</option>
          <option value="ar">العربية</option>
        </Select>
        <div className="flex items-end">
          <Switch label={t.project.captionsDefault} defaultChecked={values.captions} />
        </div>
      </fieldset>
      {!live ? (
        <p className="ui-caption mt-ui-8 text-text-secondary">{t.project.previewOnly}</p>
      ) : null}
    </section>
  );
}

export interface CreativeSample {
  readonly preset: string;
  readonly duration: string;
  readonly language: string;
  readonly captions: boolean;
}

const DEFAULT_SAMPLE: CreativeSample = {
  preset: "reels",
  duration: "45",
  language: "en",
  captions: true,
};
