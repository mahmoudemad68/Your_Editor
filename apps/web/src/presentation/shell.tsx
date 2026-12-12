"use client";

import {
  Clapperboard,
  CircleUserRound,
  Folder,
  Image as ImageIcon,
  Layers,
  Menu as MenuIcon,
  Palette,
  Plus,
  Settings,
  Type,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "./cn";
import { GlobalControls } from "./global/global-controls";
import { OfflineBanner } from "./global/offline-banner";
import { localizeAuthMessage, useMessages, type Messages } from "./i18n";
import { preferenceStore } from "./preferences";
import { productLabel } from "./product-label";
import { ProtectedSession, useSession } from "./session-view";
import { sessionClient } from "./session-client";
import { Badge } from "./ui/badge";
import { Button, IconButton } from "./ui/button";
import { Menu, MenuItem } from "./ui/menu";

/** Below this width the side navigation becomes a drawer (Figma: 1024 and 390 use a drawer). */
const DRAWER_QUERY = "(max-width: 79.99rem)";

export interface ShellNavItem {
  readonly key: string;
  readonly label: string;
  readonly icon: LucideIcon;
  /** Omitted for items that have no page in this workspace (rendered as plain text). */
  readonly href?: string;
  /** aria-current="page" — only on the exact page. */
  readonly current?: boolean;
  /** Highlights the section the page belongs to without claiming it is the page. */
  readonly section?: boolean;
  readonly badge?: string;
}

export interface ShellNavGroup {
  readonly key: string;
  readonly label?: string;
  readonly items: readonly ShellNavItem[];
}

/**
 * Shared layout of every non-editor surface: skip link, top bar (banner), side navigation that is
 * a drawer below 1280 px, and a main-content target. Live and demo shells supply their own nav.
 */
export function ShellFrame({
  brandHref,
  nav,
  topActions,
  sidebarFooter,
  bannerLandmark = true,
  children,
}: {
  brandHref: string;
  nav: readonly ShellNavGroup[];
  topActions?: ReactNode;
  sidebarFooter?: ReactNode;
  /** Off when a page-level banner (the demo disclosure) already provides the banner landmark. */
  bannerLandmark?: boolean;
  children: ReactNode;
}) {
  // The demo disclosure is itself sticky, so the demo top bar scrolls with the page.
  const sticky = bannerLandmark;
  const t = useMessages();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Focus can only return to the toggle after the top bar stops being inert, i.e. after the
  // closing render commits; focusing it synchronously in the handler is silently ignored.
  const restoreFocus = useRef(false);
  // Set when the viewport grows past the drawer breakpoint while the drawer is open. The toggle is
  // hidden then, so focus that was lost with the drawer header moves into the now-static nav.
  const focusAfterResize = useRef(false);
  const navRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    preferenceStore.apply();
  }, []);

  useEffect(() => {
    if (!open) {
      if (restoreFocus.current) {
        restoreFocus.current = false;
        toggle.current?.focus();
      } else if (focusAfterResize.current) {
        focusAfterResize.current = false;
        const active = document.activeElement;
        if (active === null || active === document.body || !active.isConnected) {
          const target =
            navRef.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
            navRef.current?.querySelector<HTMLElement>("a[href]") ??
            mainRef.current;
          target?.focus();
        }
      }
      return;
    }
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        restoreFocus.current = true;
        setOpen(false);
      }
    };
    const media = typeof window.matchMedia === "function" ? window.matchMedia(DRAWER_QUERY) : null;
    const onResize = () => {
      if (media && !media.matches) {
        focusAfterResize.current = true;
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    media?.addEventListener?.("change", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      media?.removeEventListener?.("change", onResize);
    };
  }, [open]);

  function close(restore: boolean) {
    restoreFocus.current = restore;
    setOpen(false);
  }

  const TopBar = bannerLandmark ? "header" : "div";

  return (
    <div className="flex min-h-screen flex-col bg-bg text-text-primary">
      <TopBar
        inert={open}
        {...(bannerLandmark ? {} : { role: "region", "aria-label": t.shell.workspaceBar })}
        className={cn(
          sticky && "sticky top-0 z-30",
          "flex min-h-ui-56 items-center justify-between gap-ui-8 border-b border-border-default bg-surface px-ui-16 py-ui-8",
        )}
      >
        <a
          href="#main-content"
          className="sr-only z-[60] rounded-6 bg-surface-raised px-ui-12 py-ui-8 text-text-primary shadow-ui-md focus:not-sr-only focus:fixed focus:start-ui-8 focus:top-ui-8"
        >
          {t.shell.skip}
        </a>
        <div className="flex min-w-0 items-center gap-ui-8">
          <Button
            ref={toggle}
            variant="ghost"
            size="md"
            iconOnly
            className="xl:hidden"
            aria-label={open ? t.shell.closeNavigation : t.shell.openNavigation}
            aria-expanded={open}
            aria-controls="app-nav"
            icon={
              open ? <X size={20} strokeWidth={1.5} /> : <MenuIcon size={20} strokeWidth={1.5} />
            }
            onClick={() => setOpen((value) => !value)}
          />
          <a
            href={brandHref}
            className="inline-flex min-h-ui-36 min-w-ui-32 items-center gap-ui-8 rounded-6 px-ui-4 text-lg font-semibold tracking-tight"
          >
            <Clapperboard
              aria-hidden="true"
              size={22}
              strokeWidth={1.5}
              className="text-status-info-text"
            />
            <span className="max-sm:sr-only">{productLabel()}</span>
          </a>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-ui-4 sm:gap-ui-8">
          <GlobalControls home={brandHref} />
          {topActions}
        </div>
      </TopBar>
      <div className="min-w-0 flex-1 xl:grid xl:grid-cols-[16rem_minmax(0,1fr)]">
        {open ? (
          <div
            aria-hidden="true"
            className="fixed inset-0 z-40 bg-surface-overlay xl:hidden"
            onClick={() => close(true)}
          />
        ) : null}
        <div
          id="app-nav"
          {...(open
            ? { role: "dialog", "aria-modal": true, "aria-label": t.shell.drawerLabel }
            : {})}
          className={cn(
            "border-border-default bg-surface",
            open
              ? "fixed inset-y-0 start-0 z-50 flex w-[min(18rem,85vw)] flex-col overflow-y-auto border-e shadow-ui-overlay"
              : "hidden",
            "xl:flex xl:w-auto xl:flex-col xl:border-e xl:shadow-none",
            sticky &&
              "xl:sticky xl:top-ui-56 xl:h-[calc(100vh-var(--spacing-ui-56))] xl:overflow-y-auto",
          )}
        >
          {open ? (
            <div className="flex items-center justify-between gap-ui-8 border-b border-border-default px-ui-12 py-ui-8 xl:hidden">
              <span className="font-semibold">{productLabel()}</span>
              <IconButton
                ref={closeButton}
                aria-label={t.shell.closeMenu}
                icon={<X size={20} strokeWidth={1.5} />}
                onClick={() => close(true)}
              />
            </div>
          ) : null}
          <nav
            ref={navRef}
            aria-label={t.shell.navigationLabel}
            className="grid gap-ui-16 px-ui-12 py-ui-16"
          >
            {nav.map((group) => (
              <div key={group.key} className="grid gap-ui-4">
                {group.label ? (
                  <p className="ui-caption px-ui-8 pb-ui-4 font-semibold text-text-secondary">
                    {group.label}
                  </p>
                ) : null}
                <ul className="grid gap-ui-4">
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <NavEntry item={item} onNavigate={() => setOpen(false)} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          {sidebarFooter ? (
            <section
              aria-label={t.shell.sessionRegion}
              className="mt-auto border-t border-border-default px-ui-12 py-ui-12"
            >
              {sidebarFooter}
            </section>
          ) : null}
        </div>
        <div
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          inert={open}
          className="min-w-0 outline-none"
        >
          <OfflineBanner />
          {children}
        </div>
      </div>
    </div>
  );
}

function NavEntry({ item, onNavigate }: { item: ShellNavItem; onNavigate: () => void }) {
  const Icon = item.icon;
  const body = (
    <>
      <Icon aria-hidden="true" size={18} strokeWidth={1.5} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.badge ? (
        <Badge tone="neutral" className="shrink-0">
          {item.badge}
        </Badge>
      ) : null}
    </>
  );
  const base =
    "ui-label flex min-h-ui-36 items-center gap-ui-8 rounded-6 border border-transparent px-ui-8";
  if (!item.href) {
    return <span className={cn(base, "text-text-secondary")}>{body}</span>;
  }
  return (
    <a
      href={item.href}
      onClick={onNavigate}
      {...(item.current ? { "aria-current": "page" as const } : {})}
      className={cn(
        base,
        "text-text-primary hover:bg-action-neutral-hover",
        (item.current || item.section) &&
          "border-border-focus bg-status-info-surface text-text-primary",
      )}
    >
      {body}
    </a>
  );
}

export function liveNavigation(currentPath: string, t: Messages): ShellNavGroup[] {
  const later = t.common.comingLater;
  const at = (href: string) => currentPath === href;
  return [
    {
      key: "workspace",
      label: t.shell.workspace,
      items: [
        {
          key: "projects",
          label: t.shell.projects,
          icon: Folder,
          href: "/",
          current: at("/"),
          section: currentPath.startsWith("/projects"),
        },
        {
          key: "assets",
          label: t.shell.assets,
          icon: ImageIcon,
          href: "/assets",
          current: at("/assets"),
          badge: later,
        },
        {
          key: "fonts",
          label: t.shell.fonts,
          icon: Type,
          href: "/fonts",
          current: at("/fonts"),
          badge: later,
        },
        {
          key: "components",
          label: t.shell.components,
          icon: Layers,
          href: "/components",
          current: at("/components"),
          badge: later,
        },
        {
          key: "brand-kits",
          label: t.shell.brandKits,
          icon: Palette,
          href: "/brand-kits",
          current: at("/brand-kits"),
          badge: later,
        },
      ],
    },
    {
      key: "you",
      items: [
        {
          key: "settings",
          label: t.shell.settings,
          icon: Settings,
          href: "/settings",
          current: at("/settings"),
        },
        {
          key: "account",
          label: t.shell.account,
          icon: CircleUserRound,
          href: "/account",
          current: at("/account"),
        },
      ],
    },
  ];
}

function initialsOf(email: string): string {
  const local = email.split("@")[0] ?? "";
  const parts = local.split(/[._\-+]+/u).filter(Boolean);
  const letters = (parts.length > 1 ? [parts[0], parts[1]] : [local.slice(0, 2)])
    .map((part) => Array.from(part ?? "")[0] ?? "")
    .join("");
  return letters.toLocaleUpperCase() || "?";
}

/** Signs out through the existing session client and leaves for the sign-in page. */
export function useSignOut() {
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function signOut() {
    setSigningOut(true);
    setError(null);
    void sessionClient.logout().then((message) => {
      setSigningOut(false);
      if (message) setError(message);
      else window.location.replace("/sign-in");
    });
  }
  return { signingOut, error, signOut };
}

/**
 * Live, protected application shell. It renders nothing protected until the session client has
 * confirmed the identity (ProtectedSession); the email shown is the server-returned identity.
 */
export function AppShell({
  children,
  currentPath = "/",
}: {
  children: ReactNode;
  currentPath?: string;
}) {
  return (
    <ProtectedSession>
      <LiveShell currentPath={currentPath}>{children}</LiveShell>
    </ProtectedSession>
  );
}

function LiveShell({ children, currentPath }: { children: ReactNode; currentPath: string }) {
  const t = useMessages();
  const session = useSession();
  const { signingOut, error, signOut } = useSignOut();
  const email = session.status === "authenticated" ? session.user.email : "";
  const go = (href: string) => () => window.location.assign(href);

  return (
    <ShellFrame
      brandHref="/"
      nav={liveNavigation(currentPath, t)}
      topActions={
        <>
          <Button asChild variant="primary" size="md">
            <a href="/projects/new">
              <Plus aria-hidden="true" size={16} strokeWidth={1.5} />
              <span className="max-sm:sr-only">{t.shell.newProject}</span>
            </a>
          </Button>
          <Menu
            label={t.shell.accountMenu}
            compactOnMobile
            heading={email ? `${t.shell.signedInAs} ${email}` : undefined}
            icon={
              <span className="ui-caption grid size-ui-28 place-items-center rounded-999 bg-status-info-surface font-semibold text-status-info-text">
                {initialsOf(email)}
              </span>
            }
          >
            <MenuItem onSelect={go("/account")}>{t.shell.accountSettings}</MenuItem>
            <MenuItem onSelect={go("/settings")}>{t.shell.appearance}</MenuItem>
            <MenuItem onSelect={signOut} disabled={signingOut}>
              {t.shell.signOut}
            </MenuItem>
          </Menu>
        </>
      }
      sidebarFooter={
        <div className="grid gap-ui-8">
          {email ? (
            <p className="ui-caption min-w-0 text-text-secondary">
              {t.shell.signedInAs}{" "}
              <span dir="ltr" className="overflow-anywhere text-text-primary">
                {email}
              </span>
            </p>
          ) : null}
          <Button variant="secondary" size="md" loading={signingOut} onClick={signOut}>
            {signingOut ? t.shell.signingOut : t.shell.signOut}
          </Button>
          {error ? (
            <p role="alert" className="ui-caption text-status-danger-text">
              {localizeAuthMessage(error, t)}
            </p>
          ) : null}
        </div>
      }
    >
      {children}
    </ShellFrame>
  );
}
