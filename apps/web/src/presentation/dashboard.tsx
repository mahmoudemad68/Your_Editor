"use client";
import { localizeWorkspaceMessage } from "./i18n";
import { contentLanguage } from "./text/content-language";

import {
  AudioLines,
  CircleAlert,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LogIn,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ApiResult, ProjectApi, ProjectRecord } from "../project-contract";
import { cn } from "./cn";
import {
  autoDir,
  formatDate,
  projectName,
  isoDate,
  roleLabel,
  useMessages,
  type Messages,
} from "./i18n";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { SearchField, Select } from "./ui/fields";
import { Skeleton } from "./ui/surfaces";
import { useFocusRecovery } from "./ui/use-focus-recovery";
import { SegmentedControl } from "./ui/tabs";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; projects: readonly ProjectRecord[] }
  | { status: "unauthorized" }
  | { status: "error"; message: string };

type RoleFilter = "all" | ProjectRecord["role"];
type SortKey = "updated" | "created" | "name-asc" | "name-desc";
type ViewKind = "grid" | "list";

/** The "Recent" strip only appears when the full list is long enough not to repeat it. */
export const RECENT_THRESHOLD = 6;
const RECENT_COUNT = 3;
const VIEW_STORAGE_KEY = "editagent:dashboard-view";

function readView(): ViewKind {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function writeView(view: ViewKind): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // The choice still applies for this visit.
  }
}

function instant(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function arrangeProjects(
  projects: readonly ProjectRecord[],
  query: string,
  role: RoleFilter,
  sort: SortKey,
  locale: string,
): ProjectRecord[] {
  const needle = query.trim().toLocaleLowerCase(locale);
  const filtered = projects.filter(
    (project) =>
      (role === "all" || project.role === role) &&
      (needle === "" || project.name.toLocaleLowerCase(locale).includes(needle)),
  );
  const byName = (a: ProjectRecord, b: ProjectRecord) =>
    a.name.localeCompare(b.name, locale, { sensitivity: "base" });
  const sorted = [...filtered];
  if (sort === "updated") sorted.sort((a, b) => instant(b.updatedAt) - instant(a.updatedAt));
  if (sort === "created") sorted.sort((a, b) => instant(b.createdAt) - instant(a.createdAt));
  if (sort === "name-asc") sorted.sort(byName);
  if (sort === "name-desc") sorted.sort((a, b) => byName(b, a));
  return sorted;
}

/**
 * Project dashboard (Figma B/01–B/16). It shows only fields the Project API returns: name, the
 * caller's role, created and updated instants. Search, role filter and sort run over the returned
 * list in the browser; role-gated actions follow the server-provided role and the API still
 * authorizes every command.
 */
export function Dashboard({
  api,
  projectHref = (project) => `/projects/${project.id}`,
  onboardingHref = "/onboarding",
  context,
}: {
  api: ProjectApi;
  projectHref?: (project: ProjectRecord) => string;
  /** Live only; the demo has no guided setup. */
  onboardingHref?: string | null;
  /** Extra context under the title, e.g. the demo scenario label. */
  context?: ReactNode;
}) {
  const t = useMessages();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ProjectRecord | null>(null);
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<RoleFilter>("all");
  const [sort, setSort] = useState<SortKey>("updated");
  const [view, setView] = useState<ViewKind>("grid");
  const createFocus = useRef<HTMLElement | null>(null);
  const deleteFocus = useRef<HTMLElement | null>(null);
  const headerCreateRef = useRef<HTMLButtonElement | null>(null);
  const deleteConfirmed = useRef(false);
  const refreshSequence = useRef(0);
  const rememberFocus = useFocusRecovery(headerCreateRef);
  const [notice, setNotice] = useState("");

  useEffect(() => setView(readView()), []);

  function beginCreate(trigger: HTMLElement): void {
    setNotice("");
    createFocus.current = trigger;
    setCreating(true);
  }

  function focusHeaderCreate(): void {
    const button = headerCreateRef.current;
    if (button !== null && button.isConnected && !button.disabled) {
      button.focus();
      return;
    }
    const fallback = document.querySelector<HTMLElement>("a[href='/']");
    if (fallback !== null && fallback.isConnected) {
      fallback.focus();
    }
  }

  function restoreAfterDelete(): void {
    const succeeded = deleteConfirmed.current;
    deleteConfirmed.current = false;
    if (succeeded) {
      focusHeaderCreate();
      return;
    }
    const trigger = deleteFocus.current;
    if (trigger !== null && trigger.isConnected) {
      trigger.focus();
      return;
    }
    focusHeaderCreate();
  }

  const load = useCallback(
    async (background = false) => {
      const sequence = ++refreshSequence.current;
      if (!background) setState({ status: "loading" });
      const result = await api.listProjects();
      if (sequence !== refreshSequence.current) return;
      if (background) rememberFocus();
      setState(fromList(result));
    },
    [api, rememberFocus],
  );

  useEffect(() => {
    void load();
    const unsubscribe = api.subscribe?.(() => void load(true));
    return () => {
      refreshSequence.current += 1;
      unsubscribe?.();
    };
  }, [api, load]);

  const projects = state.status === "ready" ? state.projects : [];
  const arranged = useMemo(
    () => arrangeProjects(projects, query, role, sort, t.locale),
    [projects, query, role, sort, t.locale],
  );
  const filtering = query.trim() !== "" || role !== "all";
  const recent = useMemo(
    () =>
      projects.length > RECENT_THRESHOLD
        ? arrangeProjects(projects, "", "all", "updated", t.locale).slice(0, RECENT_COUNT)
        : [],
    [projects, t.locale],
  );

  function requestDelete(project: ProjectRecord, trigger: HTMLElement) {
    setNotice("");
    deleteConfirmed.current = false;
    deleteFocus.current = trigger;
    setDeleting(project);
  }

  function clearFilters() {
    setQuery("");
    setRole("all");
    document.getElementById("project-search")?.focus();
  }

  return (
    <main className="min-w-0 px-ui-16 py-ui-24 md:px-ui-32">
      <header className="flex min-w-0 flex-wrap items-end justify-between gap-ui-12">
        <div className="min-w-0">
          <h1 className="text-latin-heading-1 font-bold tracking-tight">{t.dashboard.title}</h1>
          <p className="mt-ui-4 text-text-secondary">{t.dashboard.subtitle}</p>
          {context}
        </div>
        <Button
          ref={headerCreateRef}
          id="create-project"
          variant="primary"
          size="md"
          onClick={(event) => beginCreate(event.currentTarget)}
          disabled={state.status === "loading" || state.status === "unauthorized"}
        >
          {t.dashboard.create}
        </Button>
      </header>
      {api.subscribe && (
        <p role="status" className={notice ? "mt-ui-12 text-status-success-text" : "sr-only"}>
          {notice}
        </p>
      )}
      <div className="mt-ui-24 min-w-0">
        {state.status === "loading" ? (
          <div aria-busy="true">
            <p role="status" className="text-sm text-text-secondary">
              {t.dashboard.loading}
            </p>
            <ul
              className="mt-ui-12 grid gap-ui-16 sm:grid-cols-2 xl:grid-cols-3"
              aria-hidden="true"
            >
              {[0, 1, 2].map((key) => (
                <li key={key}>
                  <Skeleton kind="card" />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {state.status === "unauthorized" ? (
          <StatusPanel
            icon={LogIn}
            title={t.dashboard.unauthorizedTitle}
            body={t.dashboard.unauthorizedBody}
            actionLabel={t.common.tryAgain}
            onAction={() => void load()}
          />
        ) : null}
        {state.status === "error" ? (
          <StatusPanel
            icon={CircleAlert}
            tone="error"
            title={t.dashboard.errorTitle}
            body={
              api.subscribe ? (
                t.demo.projectLoadFailed
              ) : (
                <bdi
                  dir="auto"
                  lang={contentLanguage(localizeWorkspaceMessage(state.message, t.language))}
                >
                  {localizeWorkspaceMessage(state.message, t.language)}
                </bdi>
              )
            }
            actionLabel={t.common.retry}
            onAction={() => void load()}
          />
        ) : null}
        {state.status === "ready" && state.projects.length === 0 ? (
          <StatusPanel
            icon={FolderOpen}
            title={t.dashboard.emptyTitle}
            body={t.dashboard.emptyBody}
            actionLabel={t.dashboard.create}
            onAction={(trigger) => beginCreate(trigger)}
            extra={
              onboardingHref ? (
                <a
                  href={onboardingHref}
                  className="ui-label rounded-4 py-ui-4 underline underline-offset-2"
                >
                  {t.dashboard.guidedSetup}
                </a>
              ) : null
            }
          />
        ) : null}
        {state.status === "ready" && state.projects.length > 0 ? (
          <>
            {recent.length > 0 && !filtering ? (
              <section aria-labelledby="recent-projects" className="mb-ui-32">
                <h2 id="recent-projects" className="text-latin-heading-2 font-semibold">
                  {t.dashboard.recent}
                </h2>
                <ul className="mt-ui-12 grid min-w-0 gap-ui-12 sm:grid-cols-3">
                  {recent.map((project) => (
                    <li key={project.id} className="min-w-0">
                      <a
                        href={projectHref(project)}
                        className="flex min-h-ui-44 min-w-0 items-center gap-ui-12 rounded-8 border border-border-default bg-surface p-ui-12 hover:border-border-strong hover:bg-surface-raised"
                      >
                        <ProjectCover project={project} compact />
                        <span className="min-w-0">
                          <bdi
                            dir="auto"
                            lang={contentLanguage(projectName(project.name, t))}
                            className="overflow-anywhere block font-semibold"
                          >
                            {projectName(project.name, t)}
                          </bdi>
                          <span className="ui-caption block text-text-secondary">
                            {roleLabel(project.role, t)} ·{" "}
                            {t.dashboard.updatedOn(formatDate(project.updatedAt, t))}
                          </span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section aria-labelledby="all-projects" className="min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-ui-8">
                <h2 id="all-projects" className="text-latin-heading-2 font-semibold">
                  {t.dashboard.all}
                </h2>
                <p role="status" className="text-sm text-text-secondary">
                  {filtering
                    ? t.dashboard.shown(arranged.length, projects.length)
                    : t.dashboard.count(projects.length)}
                </p>
              </div>
              <div className="mt-ui-12 grid min-w-0 items-end gap-ui-12 md:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
                <SearchField
                  id="project-search"
                  label={t.dashboard.search}
                  placeholder={t.dashboard.searchPlaceholder}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  autoComplete="off"
                  enterKeyHint="search"
                />
                <Select
                  label={t.dashboard.role}
                  value={role}
                  onChange={(event) => setRole(event.target.value as RoleFilter)}
                >
                  <option value="all">{t.dashboard.allRoles}</option>
                  <option value="owner">{t.common.owner}</option>
                  <option value="editor">{t.common.editor}</option>
                  <option value="viewer">{t.common.viewer}</option>
                </Select>
                <Select
                  label={t.dashboard.sort}
                  value={sort}
                  onChange={(event) => setSort(event.target.value as SortKey)}
                >
                  <option value="updated">{t.dashboard.sortUpdated}</option>
                  <option value="created">{t.dashboard.sortCreated}</option>
                  <option value="name-asc">{t.dashboard.sortNameAsc}</option>
                  <option value="name-desc">{t.dashboard.sortNameDesc}</option>
                </Select>
                <SegmentedControl
                  label={t.dashboard.view}
                  value={view}
                  onValueChange={(next) => {
                    const kind = next === "list" ? "list" : "grid";
                    setView(kind);
                    writeView(kind);
                  }}
                  options={[
                    { value: "grid", label: t.dashboard.grid },
                    { value: "list", label: t.dashboard.list },
                  ]}
                />
              </div>
              {arranged.length === 0 ? (
                <StatusPanel
                  icon={Search}
                  title={t.dashboard.noResultsTitle}
                  body={t.dashboard.noResultsBody}
                  actionLabel={t.dashboard.clear}
                  onAction={clearFilters}
                  className="mt-ui-16"
                />
              ) : view === "grid" ? (
                <ul className="mt-ui-16 grid min-w-0 gap-ui-16 sm:grid-cols-2 xl:grid-cols-3">
                  {arranged.map((project) => (
                    <li key={project.id} className="min-w-0">
                      <ProjectCard
                        project={project}
                        href={projectHref(project)}
                        onDelete={(trigger) => requestDelete(project, trigger)}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <ProjectTable
                  projects={arranged}
                  href={projectHref}
                  onDelete={requestDelete}
                  t={t}
                />
              )}
            </section>
          </>
        ) : null}
      </div>
      <CreateProjectDialog
        open={creating}
        api={api}
        onOpenChange={setCreating}
        restoreFocus={() => {
          if (createFocus.current?.isConnected) createFocus.current.focus();
          else focusHeaderCreate();
        }}
        onCreated={(project) => {
          if (api.subscribe) {
            setNotice(t.demo.projectCreated);
            return;
          }
          setState((current) => {
            if (current.status !== "ready") {
              return { status: "ready", projects: [project] };
            }
            return { status: "ready", projects: [...current.projects, project] };
          });
        }}
      />
      <DeleteProjectDialog
        project={deleting}
        stale={Boolean(
          api.subscribe &&
          deleting &&
          state.status === "ready" &&
          !state.projects.some(({ id }) => id === deleting.id),
        )}
        api={api}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
          }
        }}
        restoreFocus={restoreAfterDelete}
        onDeleted={(projectId) => {
          deleteConfirmed.current = true;
          setDeleting(null);
          if (api.subscribe) {
            setNotice(t.demo.projectDeleted);
            return;
          }
          setState((current) => {
            if (current.status !== "ready") {
              return current;
            }
            return {
              status: "ready",
              projects: current.projects.filter((project) => project.id !== projectId),
            };
          });
        }}
      />
    </main>
  );
}

function fromList(result: ApiResult<readonly ProjectRecord[]>): LoadState {
  if (result.ok) {
    return { status: "ready", projects: result.data };
  }
  if (result.status === 401) {
    return { status: "unauthorized" };
  }
  return { status: "error", message: result.message };
}

const coverTones = [
  { className: "bg-track-video-surface text-track-video-text", icon: Film },
  { className: "bg-track-audio-surface text-track-audio-text", icon: AudioLines },
  { className: "bg-track-caption-surface text-track-caption-text", icon: ImageIcon },
] as const;

function coverTone(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return coverTones[hash % coverTones.length] ?? coverTones[0];
}

/** Decorative cover. The API returns no thumbnail, so this never pretends to show media. */
export function ProjectCover({
  project,
  compact = false,
}: {
  project: ProjectRecord;
  compact?: boolean;
}) {
  const tone = coverTone(project.id);
  const Icon = tone.icon;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-8",
        tone.className,
        compact ? "size-ui-40" : "h-ui-64 w-full sm:h-24",
      )}
    >
      <Icon size={compact ? 18 : 24} strokeWidth={1.5} />
    </span>
  );
}

function ProjectCard({
  project,
  href,
  onDelete,
}: {
  project: ProjectRecord;
  href: string;
  onDelete: (trigger: HTMLElement) => void;
}) {
  const t = useMessages();
  return (
    <article className="flex h-full min-w-0 flex-col gap-ui-12 overflow-x-clip rounded-12 border border-border-default bg-surface p-ui-12 hover:border-border-strong">
      <ProjectCover project={project} />
      <div className="min-w-0">
        <h3 className="min-w-0 overflow-anywhere text-latin-heading-4 font-semibold">
          <bdi
            dir="auto"
            lang={contentLanguage(projectName(project.name, t))}
            className="overflow-anywhere"
          >
            {projectName(project.name, t)}
          </bdi>
        </h3>
        <p className="ui-caption mt-ui-4 flex flex-wrap gap-x-ui-4 text-text-secondary">
          <span className="font-semibold text-text-primary">{roleLabel(project.role, t)}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={isoDate(project.createdAt)}>
            {t.dashboard.createdOn(formatDate(project.createdAt, t))}
          </time>
        </p>
        <p className="ui-caption text-text-secondary">
          <time dateTime={isoDate(project.updatedAt)}>
            {t.dashboard.updatedOn(formatDate(project.updatedAt, t))}
          </time>
        </p>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-ui-8">
        <Button asChild variant="secondary" size="md">
          <a href={href}>{t.dashboard.open}</a>
        </Button>
        {project.role === "owner" ? (
          <Button
            variant="ghost"
            size="md"
            className="text-status-danger-text"
            onClick={(event) => onDelete(event.currentTarget)}
          >
            {t.dashboard.delete}
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function ProjectTable({
  projects,
  href,
  onDelete,
  t,
}: {
  projects: readonly ProjectRecord[];
  href: (project: ProjectRecord) => string;
  onDelete: (project: ProjectRecord, trigger: HTMLElement) => void;
  t: Messages;
}) {
  return (
    <div className="mt-ui-16 min-w-0 overflow-x-auto rounded-12 border border-border-default">
      <table className="w-full min-w-[36rem] border-collapse text-start text-sm">
        <caption className="sr-only">{t.dashboard.all}</caption>
        <thead className="bg-surface-raised text-text-secondary">
          <tr>
            <th scope="col" className="px-ui-12 py-ui-8 text-start font-semibold">
              {t.dashboard.name}
            </th>
            <th scope="col" className="px-ui-12 py-ui-8 text-start font-semibold">
              {t.dashboard.role}
            </th>
            <th scope="col" className="px-ui-12 py-ui-8 text-start font-semibold">
              {t.dashboard.created}
            </th>
            <th scope="col" className="px-ui-12 py-ui-8 text-start font-semibold">
              {t.dashboard.updated}
            </th>
            <th scope="col" className="px-ui-12 py-ui-8 text-start font-semibold">
              <span className="sr-only">{t.dashboard.actions}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {projects.map((project) => (
            <tr key={project.id} className="border-t border-border-default bg-surface">
              <th scope="row" className="max-w-[24rem] px-ui-12 py-ui-8 text-start font-semibold">
                <a
                  href={href(project)}
                  className="overflow-anywhere inline-flex min-h-ui-24 items-center rounded-4 underline-offset-4 hover:underline"
                >
                  <bdi
                    dir="auto"
                    lang={contentLanguage(projectName(project.name, t))}
                    className="overflow-anywhere"
                  >
                    {projectName(project.name, t)}
                  </bdi>
                </a>
              </th>
              <td className="px-ui-12 py-ui-8">{roleLabel(project.role, t)}</td>
              <td className="px-ui-12 py-ui-8">
                <time dateTime={isoDate(project.createdAt)}>
                  {formatDate(project.createdAt, t)}
                </time>
              </td>
              <td className="px-ui-12 py-ui-8">
                <time dateTime={isoDate(project.updatedAt)}>
                  {formatDate(project.updatedAt, t)}
                </time>
              </td>
              <td className="px-ui-12 py-ui-8 text-end">
                {project.role === "owner" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-status-danger-text"
                    aria-label={t.project.deleteNamed(projectName(project.name, t))}
                    onClick={(event) => onDelete(project, event.currentTarget)}
                  >
                    {t.dashboard.delete}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const inputClass =
  "ui-body mt-ui-4 block min-h-ui-36 w-full min-w-0 rounded-6 border border-border-strong bg-surface-sunken px-ui-12 text-start text-text-primary aria-invalid:border-status-danger-text";

export function CreateProjectDialog({
  open,
  api,
  onOpenChange,
  onCreated,
  restoreFocus,
}: {
  open: boolean;
  api: ProjectApi;
  onOpenChange: (open: boolean) => void;
  onCreated: (project: ProjectRecord) => void;
  restoreFocus?: () => void;
}) {
  const t = useMessages();
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(): Promise<void> {
    if (pending) return;
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError(t.dashboard.nameRequired);
      document.getElementById("project-name")?.focus();
      return;
    }
    setPending(true);
    setError(null);
    const result = await api.createProject(trimmed);
    setPending(false);
    if (!result.ok) {
      setError(
        result.status === 401
          ? t.dashboard.signInRequired
          : api.subscribe
            ? result.status === 400
              ? t.demo.projectInvalidName
              : t.demo.projectSaveFailed
            : localizeWorkspaceMessage(result.message, t.language),
      );
      return;
    }
    setName("");
    onOpenChange(false);
    onCreated(result.data);
  }

  return (
    <Dialog
      open={open}
      variant="default"
      closeLabel={t.common.close}
      onOpenChange={(next) => {
        if (!pending) {
          setError(null);
          onOpenChange(next);
        }
      }}
      initialFocus={nameField}
      title={t.dashboard.createTitle}
      description={t.dashboard.createDescription}
      restoreFocus={restoreFocus}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="ui-label block" htmlFor="project-name">
          {t.dashboard.nameLabel}
        </label>
        <input
          ref={nameField}
          id="project-name"
          className={inputClass}
          value={name}
          dir={autoDir(name)}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          required
          aria-invalid={error !== null}
          aria-describedby={error ? "project-name-error" : undefined}
        />
        {error ? (
          <p
            id="project-name-error"
            className="overflow-anywhere ui-caption mt-ui-4 text-status-danger-text"
            role="alert"
          >
            <bdi dir="auto" lang={contentLanguage(error)}>
              {error}
            </bdi>
          </p>
        ) : null}
        <div className="mt-ui-16 flex flex-wrap justify-end gap-ui-8">
          <Button
            type="button"
            variant="secondary"
            size="md"
            onClick={() => {
              if (!pending) onOpenChange(false);
            }}
            disabled={!api.subscribe && pending}
            aria-disabled={(api.subscribe && pending) || undefined}
          >
            {t.common.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={!api.subscribe && pending}
            aria-disabled={(api.subscribe && pending) || undefined}
          >
            {pending ? t.dashboard.creating : t.dashboard.createConfirm}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteProjectDialog({
  project,
  stale,
  api,
  onOpenChange,
  onDeleted,
  restoreFocus,
}: {
  project: ProjectRecord | null;
  stale: boolean;
  api: ProjectApi;
  onOpenChange: (open: boolean) => void;
  onDeleted: (projectId: string) => void;
  restoreFocus?: () => void;
}) {
  const t = useMessages();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (stale && document.activeElement === confirmRef.current && !pending) {
      cancelRef.current?.focus();
    } else if (error !== null && !api.subscribe) {
      confirmRef.current?.focus();
    }
  }, [api, error, pending, stale]);

  async function confirm(): Promise<void> {
    if (project === null || stale || pending) {
      return;
    }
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
    onDeleted(project.id);
  }

  return (
    <Dialog
      open={project !== null}
      variant="destructive"
      closeLabel={t.common.close}
      onOpenChange={(open) => {
        if (!pending) {
          setError(null);
          onOpenChange(open);
        }
      }}
      // Same title as the project page's confirmation (Figma B/39): it names the project.
      title={
        project === null
          ? t.project.deleteProject
          : t.project.deleteTitle(projectName(project.name, t))
      }
      restoreFocus={restoreFocus}
      description={
        project === null ? undefined : t.dashboard.deleteDescription(projectName(project.name, t))
      }
    >
      <p className="text-sm text-text-secondary">{t.dashboard.deleteConsequence}</p>
      {error || (stale && !pending) ? (
        <p className="overflow-anywhere mt-ui-12 text-sm text-status-danger-text" role="alert">
          {error ?? t.demo.projectGone}
        </p>
      ) : null}
      <div className="mt-ui-16 flex flex-wrap justify-end gap-ui-8">
        <Button
          type="button"
          ref={cancelRef}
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
          type="button"
          variant="danger"
          size="md"
          disabled={!api.subscribe && pending}
          aria-disabled={(api.subscribe && (pending || stale)) || undefined}
          onClick={() => void confirm()}
        >
          {pending ? t.dashboard.deleting : t.dashboard.deleteConfirm}
        </Button>
      </div>
    </Dialog>
  );
}

export function StatusPanel({
  icon: Icon,
  tone = "neutral",
  title,
  body,
  actionLabel,
  onAction,
  extra,
  className,
}: {
  icon: typeof FolderOpen;
  tone?: "neutral" | "error";
  title: string;
  body: ReactNode;
  actionLabel: string;
  onAction: (trigger: HTMLElement) => void;
  extra?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 justify-items-center gap-ui-12 rounded-12 border border-border-default bg-surface p-ui-24 text-center",
        className,
      )}
    >
      <span
        className={cn(
          "grid size-ui-44 place-items-center rounded-12",
          tone === "error"
            ? "bg-status-danger-surface text-status-danger-text"
            : "bg-surface-raised text-text-secondary",
        )}
      >
        <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
      </span>
      <h2 className="overflow-anywhere text-latin-heading-3 font-semibold">{title}</h2>
      <p className="overflow-anywhere max-w-xl text-sm text-text-secondary">{body}</p>
      <div className="flex flex-wrap items-center justify-center gap-ui-12">
        <Button variant="secondary" size="md" onClick={(event) => onAction(event.currentTarget)}>
          {actionLabel}
        </Button>
        {extra}
      </div>
    </div>
  );
}
