"use client";

import { Activity, Bell, CircleHelp, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useMessages } from "../i18n";
import { usePreferenceStore } from "../preferences-provider";
import { sessionClient } from "../session-client";
import { Banner } from "../ui/banner";
import { Button, IconButton } from "../ui/button";
import { Switch } from "../ui/choices";
import { Dialog } from "../ui/dialog";
import { useWorkspace, useWorkspaceMode } from "../workspace/workspace-provider";
import { AccessPanel, accessCopy } from "./access-panel";
import { ActivityPanel } from "./activity-panel";
import { CommandPalette, type Command } from "./command-palette";
import { globalCopy } from "./copy";
import { ShortcutHelp } from "./shortcut-help";
import { workspaceShortcut } from "./shortcut-keys";
import { useWorkspaceActivity } from "./use-project-activity";
import {
  clearDemoStorage,
  projectRole,
  projectScope,
  resetDemoWorkspace,
  accessFromResponse,
  type Access,
} from "./workspace-access";

type Pane = "palette" | "shortcuts" | "notifications" | "activity" | "reset";
export const DemoGlobalProject = createContext<string | null>(null);

const HELP_PREFERENCE = "editagent:shortcut-help";
const RESET_NOTICE = "editagent-demo:workspace-reset-notice";
const PANEL_LAYOUT = `
.ui-dialog:has([data-global-pane="palette"]) {
  inline-size: min(41.5rem, calc(100% - 2rem));
  inset-block-start: clamp(1rem, 10dvb, 6rem);
  margin-block-start: 0;
  max-block-size: min(calc(100dvb - 2rem), 85dvb);
}

.ui-dialog:has([data-global-pane="shortcuts"]) {
  inline-size: min(40rem, calc(100% - 2rem));
}

.ui-dialog:has([data-global-pane="activity"], [data-global-pane="notifications"]) {
  inline-size: min(30rem, calc(100% - 2rem));
}
`;

export function GlobalControls({ home }: { home: string }) {
  const mode = useWorkspaceMode();
  const pathname = usePathname();
  return mode && pathname ? (
    <WorkspaceControls key={pathname} pathname={pathname} home={home} />
  ) : null;
}

function WorkspaceControls({ pathname, home }: { pathname: string; home: string }) {
  const { language } = useMessages();
  const copy = globalCopy[language];
  const workspace = useWorkspace();
  const router = useRouter();
  const preferences = usePreferenceStore();
  const demo = workspace.mode.kind === "demo";
  const sampleProjectId = useContext(DemoGlobalProject);
  const scope = projectScope(pathname, workspace.mode, sampleProjectId);
  const projectId = scope?.id;
  const [pane, setPane] = useState<Pane | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [checking, setChecking] = useState(false);
  const [helpKey, setHelpKey] = useState(true);
  const [resetOutcome, setResetOutcome] =
    useState<Awaited<ReturnType<typeof resetDemoWorkspace>>>();
  const [cleanupRemaining, setCleanupRemaining] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);
  const [resetting, setResetting] = useState(false);
  const resetPending = useRef(false);
  const resetAttempt = useRef(0);
  const resetDismiss = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const paletteButton = useRef<HTMLButtonElement>(null);
  const lookup = useRef<AbortController | null>(null);
  const { items, track } = useWorkspaceActivity();

  const check = useCallback(
    async (trackActivity: boolean) => {
      if (
        !projectId ||
        lookup.current ||
        (access?.kind === "limited" && (access.retryAt ?? 0) > Date.now())
      )
        return;
      const controller = new AbortController();
      lookup.current = controller;
      setChecking(true);
      let next: Access;
      try {
        if (demo) {
          const result = await workspace.projects.listProjects();
          next = result.ok ? projectRole(result.data, projectId) : { kind: "unavailable" };
        } else {
          // Resolve current membership only when requested. The existing authenticated transport
          // handles refresh and sign-in. Read Retry-After from the response when the BFF exposes it.
          const response = await sessionClient.authenticatedFetch("/api/projects", {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          });
          next = await accessFromResponse(response, projectId);
        }
      } catch {
        next = { kind: "error" };
      }
      if (!controller.signal.aborted) {
        if (next.kind === "unavailable") track(false);
        else if (trackActivity && next.kind === "ready") track(true);
        setAccess(next);
        setChecking(false);
      }
      if (lookup.current === controller) lookup.current = null;
    },
    [access, demo, projectId, track, workspace.projects],
  );

  useEffect(() => () => lookup.current?.abort(), []);
  useEffect(() => {
    if (!demo) return;
    try {
      if (window.sessionStorage.getItem(RESET_NOTICE) !== "complete") return;
      window.sessionStorage.removeItem(RESET_NOTICE);
      setResetNotice(true);
    } catch {
      // The reset dialog can show the completed outcome when session storage is unavailable.
    }
  }, [demo]);
  useEffect(() => {
    try {
      setHelpKey(window.localStorage.getItem(HELP_PREFERENCE) !== "off");
    } catch {
      // This device can still change the preference for the current page.
    }
  }, []);

  const show = useCallback(
    (next: Pane, trigger?: HTMLElement) => {
      const target = trigger ?? document.activeElement;
      origin.current = target instanceof HTMLElement && target !== document.body ? target : null;
      setPane(next);
      if (next === "palette" || next === "notifications" || next === "activity")
        void check(next !== "palette");
    },
    [check],
  );

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        pane ||
        document.querySelector(
          '[role="dialog"]:not([hidden]), [role="menu"]:not([hidden]), dialog[open]',
        )
      )
        return;
      const shortcut = workspaceShortcut(event);
      if (!shortcut || (shortcut === "shortcuts" && !helpKey)) return;
      event.preventDefault();
      show(shortcut);
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [helpKey, pane, show]);

  function close() {
    if (pane === "reset" && resetOutcome === "complete") window.location.reload();
    setPane(null);
    setResetOutcome(undefined);
  }

  async function reset() {
    if (!workspace.demoMedia || resetPending.current) return;
    resetPending.current = true;
    resetAttempt.current += 1;
    setResetting(true);
    setResetOutcome(undefined);
    try {
      const outcome = await resetDemoWorkspace(
        workspace.demoMedia,
        () => clearDemoStorage(window.localStorage),
        cleanupRemaining,
      );
      setCleanupRemaining(outcome === "partial");
      if (outcome !== "complete") {
        setResetOutcome(outcome);
        return;
      }
      try {
        window.sessionStorage.setItem(RESET_NOTICE, "complete");
      } catch {
        resetDismiss.current?.focus();
        setResetOutcome("complete");
        return;
      }
      window.location.reload();
    } finally {
      resetPending.current = false;
      setResetting(false);
    }
  }

  function toggleHelp(checked: boolean) {
    setHelpKey(checked);
    try {
      window.localStorage.setItem(HELP_PREFERENCE, checked ? "on" : "off");
    } catch {
      // The in-memory switch still applies.
    }
  }

  const routes: Command[] = [];
  function projectRoute(id: string, label: string, href: string) {
    routes.push({
      id,
      label,
      run: () => {
        close();
        if (preferences.needsDocumentNavigation()) window.location.assign(href);
        else router.push(href);
      },
    });
  }
  function route(id: string, label: string, href: string) {
    routes.push({ id, label, run: () => window.location.assign(href) });
  }
  if (scope && access?.kind === "ready" && !checking) {
    projectRoute("media", copy.media, scope.media);
    if (scope.editor) projectRoute("editor", copy.openEditor, scope.editor);
    projectRoute("runs", copy.runs, scope.runs);
    projectRoute("renders", copy.renders, scope.renders);
    if (access.role === "owner" || access.role === "editor")
      projectRoute("project-settings", copy.settings, scope.settings);
  }
  route("projects", copy.allProjects, home);
  if (demo) route("scenarios", copy.scenarios, "/demo");
  else {
    route("new", copy.newProject, "/projects/new");
    route("appearance", copy.appearance, "/settings");
  }
  routes.push({ id: "help", label: copy.shortcuts, keys: "?", run: () => setPane("shortcuts") });
  if (demo) routes.push({ id: "reset", label: copy.reset, run: () => setPane("reset") });

  const titles = {
    palette: copy.palette,
    shortcuts: copy.shortcuts,
    notifications: copy.notifications,
    activity: copy.activity,
    reset: cleanupRemaining ? copy.retryResetCleanup : copy.resetTitle,
  };
  const descriptions = {
    palette: undefined,
    shortcuts: copy.shortcutsBody,
    notifications: copy.notificationsBody,
    activity: copy.activityBody,
    reset: cleanupRemaining || resetOutcome === "complete" ? undefined : copy.resetBody,
  };
  const projectPane = pane === "activity" || pane === "notifications";
  const failure =
    pane && (projectPane || pane === "palette") && access && access.kind !== "ready" && !checking
      ? access
      : null;
  const [title, description] = failure
    ? accessCopy(failure, copy)
    : pane
      ? [titles[pane], descriptions[pane]]
      : ["", undefined];
  const shortcutSwitch = language === "ar" ? "تفعيل مفتاح ؟ العام" : "Enable the global ? shortcut";

  return (
    <>
      <style href="global-controls" precedence="default">
        {PANEL_LAYOUT}
      </style>
      <span className="sr-only" role="status">
        {resetNotice ? copy.resetComplete : ""}
      </span>
      {resetNotice && (
        <div className="fixed end-ui-12 bottom-ui-12 z-40 w-[min(338px,calc(100%-1.5rem))]">
          <Banner
            variant="success"
            title={copy.resetComplete}
            dismissLabel={copy.close}
            onDismiss={() => {
              setResetNotice(false);
              paletteButton.current?.focus();
            }}
          />
        </div>
      )}
      <IconButton
        ref={paletteButton}
        size="md"
        aria-label={copy.palette}
        aria-keyshortcuts="Control+K Meta+K"
        aria-haspopup="dialog"
        icon={<Search size={18} />}
        onClick={(event) => show("palette", event.currentTarget)}
      />
      <IconButton
        size="md"
        aria-label={copy.shortcuts}
        aria-keyshortcuts={helpKey ? (language === "ar" ? "؟" : "?") : undefined}
        aria-haspopup="dialog"
        icon={<CircleHelp size={18} />}
        onClick={(event) => show("shortcuts", event.currentTarget)}
        className="max-sm:hidden"
      />
      <IconButton
        size="md"
        aria-label={copy.notifications}
        aria-haspopup="dialog"
        icon={<Bell size={18} />}
        onClick={(event) => show("notifications", event.currentTarget)}
      />
      <IconButton
        size="md"
        aria-label={copy.activity}
        aria-haspopup="dialog"
        icon={<Activity size={18} />}
        onClick={(event) => show("activity", event.currentTarget)}
      />
      <Dialog
        open={pane !== null}
        onOpenChange={(open) => {
          if (!open && !resetPending.current) close();
        }}
        title={title ?? ""}
        description={description}
        closeLabel={copy.close}
        variant={pane === "reset" ? "destructive" : "default"}
        restoreFocus={() => {
          const target = origin.current;
          if (target?.isConnected) target.focus({ preventScroll: true });
          else paletteButton.current?.focus({ preventScroll: true });
        }}
      >
        <div data-global-pane={pane ?? undefined}>
          {demo && <p className="ui-caption mb-ui-8 text-status-warning-text">{copy.simulated}</p>}
          {failure && (
            <AccessPanel
              access={failure}
              retry={() => void check(projectPane)}
              home={home}
              close={close}
            />
          )}
          {pane === "palette" && !failure && <CommandPalette commands={routes} />}
          {pane === "shortcuts" && (
            <>
              <Switch
                autoFocus
                label={shortcutSwitch}
                checked={helpKey}
                onChange={(event) => toggleHelp(event.target.checked)}
              />
              <div className="mt-ui-12">
                <ShortcutHelp close={close} editor={pathname.endsWith("/editor")} />
              </div>
            </>
          )}
          {projectPane &&
            !failure &&
            (checking || (scope && !access) ? (
              <p role="status" className="ui-label text-text-secondary">
                {copy.loading}
              </p>
            ) : (
              <ActivityPanel
                items={items}
                scope={scope}
                notifications={pane === "notifications"}
                onNavigate={close}
              />
            ))}
          {pane === "reset" && (
            <>
              {resetOutcome === "failed" && (
                <Banner
                  key={resetAttempt.current}
                  className="mb-ui-8"
                  variant="error"
                  role="alert"
                  title={copy.resetFailed}
                />
              )}
              {cleanupRemaining && (
                <Banner
                  key={resetAttempt.current}
                  className="mb-ui-8"
                  variant="warning"
                  role={resetOutcome === "partial" ? "alert" : undefined}
                  title={copy.resetPartial}
                />
              )}
              {resetOutcome === "complete" && (
                <Banner
                  className="mb-ui-8"
                  variant="success"
                  role="status"
                  title={copy.resetComplete}
                />
              )}
              <div className="flex flex-wrap gap-ui-8">
                <Button
                  ref={resetDismiss}
                  size="md"
                  autoFocus
                  aria-disabled={resetting || undefined}
                  onClick={() => {
                    if (!resetPending.current) close();
                  }}
                >
                  {copy.continueDemo}
                </Button>
                {resetOutcome !== "complete" && (
                  <Button
                    size="md"
                    variant={cleanupRemaining ? "primary" : "danger"}
                    aria-disabled={resetting || undefined}
                    onClick={() => void reset()}
                  >
                    {cleanupRemaining ? copy.retryResetCleanup : copy.reset}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </Dialog>
    </>
  );
}
