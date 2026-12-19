"use client";

import { useEditorCopy } from "./copy";

import {
  CircleAlert,
  CircleCheck,
  Clapperboard,
  CloudOff,
  Eye,
  LoaderCircle,
  PencilLine,
  Redo2,
  Share,
  Undo2,
} from "lucide-react";
import type { ReactNode } from "react";
import { exportCopy } from "../export/export-copy";
import { usePreferences } from "../i18n";
import { cn } from "../cn";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Breadcrumb } from "../ui/surfaces";
import { Tooltip } from "../ui/tooltip";
import type { SaveState } from "./use-editor-controller";

const SAVE: Record<SaveState, { label: string; icon: ReactNode; className: string }> = {
  empty: { label: "No timeline yet", icon: null, className: "text-text-secondary" },
  unloaded: {
    label: "Not loaded",
    icon: <CircleAlert size={14} />,
    className: "border-status-danger-text/60 bg-status-danger-surface text-status-danger-text",
  },
  loading: {
    label: "Loading…",
    icon: <LoaderCircle size={14} className="motion-safe:animate-spin" />,
    className: "text-text-secondary",
  },
  saved: {
    label: "Saved",
    icon: <CircleCheck size={14} />,
    className: "border-status-success-text/60 bg-status-success-surface text-status-success-text",
  },
  unsaved: {
    label: "Unsaved draft",
    icon: <PencilLine size={14} />,
    className: "border-status-warning-text/60 bg-status-warning-surface text-status-warning-text",
  },
  saving: {
    label: "Saving…",
    icon: <LoaderCircle size={14} className="motion-safe:animate-spin" />,
    className: "border-status-info-text/60 bg-status-info-surface text-status-info-text",
  },
  conflict: {
    label: "Conflict — saved version changed",
    icon: <CircleAlert size={14} />,
    className: "border-status-danger-text/60 bg-status-danger-surface text-status-danger-text",
  },
  offline: {
    // The offline banner (UI-05 J/07) explains the draft; the chip only states the save status.
    label: "Offline",
    icon: <CloudOff size={14} />,
    className: "border-status-warning-text/60 bg-status-warning-surface text-status-warning-text",
  },
};

const saveBadge =
  "ui-label col-start-1 row-start-1 inline-flex min-h-ui-24 items-center gap-ui-4 rounded-6 border border-transparent px-ui-8";

/**
 * Undo or Redo. An unavailable button stays focusable (`aria-disabled`) so keyboard and pointer
 * users can reach the visible tooltip that says why, which is also its accessible description.
 */
function HistoryButton({
  label,
  shortcut,
  keys,
  icon,
  action,
}: {
  label: string;
  shortcut: string;
  keys: string;
  icon: ReactNode;
  action: { disabled: boolean; reason: string | null; run: () => void };
}) {
  return (
    <Tooltip placement="below" content={action.disabled ? action.reason : `${label} (${shortcut})`}>
      <Button
        variant="ghost"
        size="sm"
        icon={icon}
        aria-disabled={action.disabled || undefined}
        aria-keyshortcuts={keys}
        onClick={action.disabled ? undefined : action.run}
      >
        <span className="max-xl:sr-only">{label}</span>
      </Button>
    </Tooltip>
  );
}

export function ProjectBar({
  mode,
  projectName,
  backHref,
  role,
  projectPending,
  saveState,
  version,
  hasTimeline,
  undo,
  redo,
  onReload,
  reloadDisabled,
  onPreview,
  onExport,
  utilities,
}: {
  mode: "live" | "demo";
  projectName: string;
  backHref: string;
  role: string | null;
  projectPending: boolean;
  saveState: SaveState;
  version: string | null;
  hasTimeline: boolean;
  undo: { disabled: boolean; reason: string | null; run: () => void };
  redo: { disabled: boolean; reason: string | null; run: () => void };
  onReload: (() => void) | null;
  reloadDisabled: boolean;
  onPreview: () => void;
  onExport: () => void;
  /** The workspace's global controls: command palette, shortcuts, notifications, activity. */
  utilities?: ReactNode;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  const save = SAVE[saveState];
  const compact = !hasTimeline;
  const versionLabel = mode === "demo" ? copyText("Sample state") : copyText("State");
  const roleBadge =
    role || (mode === "demo" && projectPending) ? (
      <span className="grid justify-items-start">
        {role ? (
          <Badge tone="neutral" className="col-start-1 row-start-1">
            {copyText(role[0]!.toUpperCase() + role.slice(1))}
          </Badge>
        ) : null}
        {mode === "demo" ? (
          <Badge tone="neutral" aria-hidden="true" className="invisible col-start-1 row-start-1">
            {copyText("Owner")}
          </Badge>
        ) : null}
      </span>
    ) : null;
  return (
    <section
      aria-label={copyText("Project bar")}
      className="flex flex-wrap items-center gap-x-ui-12 gap-y-ui-4 border-b border-border-default bg-surface px-ui-12 py-ui-8"
    >
      <Clapperboard size={20} aria-hidden="true" className="shrink-0 text-text-secondary" />
      <Breadcrumb
        label={copyText("Breadcrumb")}
        singleLine
        className={cn(
          "[min-inline-size:0] xl:flex-1",
          mode === "live"
            ? "max-sm:basis-[calc(100%-20px-var(--spacing-ui-12))] sm:max-xl:basis-60"
            : "max-xl:basis-48",
        )}
        items={[
          {
            label: mode === "demo" ? copyText("Demo") : copyText("Projects"),
            href: mode === "demo" ? "/demo" : "/",
          },
          { label: projectName, href: backHref, truncate: true },
          { label: copyText("Editor") },
        ]}
      />
      <div className="flex flex-wrap items-center gap-x-ui-12 gap-y-ui-4">
        {/* Let loading, success and failure share the same space. */}
        <span className="grid justify-items-start">
          <span role="status" className={cn(saveBadge, save.className)}>
            {save.icon ? <span aria-hidden="true">{save.icon}</span> : null}
            {copyText(save.label)}
          </span>
          {hasTimeline
            ? [SAVE.loading.label, SAVE.saved.label, SAVE.unloaded.label].map((label) => (
                <span key={label} aria-hidden="true" className={cn(saveBadge, "invisible")}>
                  <span className="size-[14px]" />
                  {copyText(label)}
                </span>
              ))
            : null}
        </span>
        {version ? (
          <span
            className="ui-caption timecode hidden text-text-muted 2xl:inline"
            title={copyText("Saved timeline state")}
          >
            {versionLabel} {version}
          </span>
        ) : null}
        {onReload || (hasTimeline && saveState === "loading") ? (
          <Button
            variant="ghost"
            size="sm"
            aria-hidden={!onReload || undefined}
            aria-disabled={Boolean(onReload && !version && reloadDisabled) || undefined}
            className={cn(!onReload && "invisible", !version && "2xl:relative")}
            disabled={!onReload || Boolean(version && reloadDisabled)}
            onClick={onReload && !reloadDisabled ? onReload : undefined}
          >
            <span className={cn(!version && "2xl:absolute")}>
              {copyText("Reload")}
              <span className="max-xl:sr-only">{" " + copyText("saved timeline")}</span>
            </span>
            {!version ? (
              <span aria-hidden="true" className="invisible hidden gap-ui-12 2xl:inline-flex">
                <span className="ui-caption timecode">{versionLabel} 00000000</span>
                <span>{copyText("Reload saved timeline")}</span>
              </span>
            ) : null}
          </Button>
        ) : null}
      </div>
      {/* In an empty editor, let the controls share the save status row on narrow screens. */}
      <div
        className={cn("ms-auto flex flex-wrap items-center gap-ui-8", compact && "max-sm:contents")}
      >
        {mode === "demo" ? (
          <Badge tone="warning" title={exportCopy(language).simulated}>
            {copyText("Demo · simulated")}
          </Badge>
        ) : null}
        {compact ? null : roleBadge}
        <HistoryButton
          label={copyText("Undo")}
          shortcut="Ctrl+Z"
          keys="Control+Z Meta+Z"
          icon={<Undo2 size={16} />}
          action={undo}
        />
        <HistoryButton
          label={copyText("Redo")}
          shortcut="Ctrl+Shift+Z"
          keys="Control+Shift+Z Meta+Shift+Z"
          icon={<Redo2 size={16} />}
          action={redo}
        />
        <Button variant="ghost" size="sm" icon={<Eye size={16} />} onClick={onPreview}>
          <span className="max-xl:sr-only">{copyText("Preview")}</span>
        </Button>
        <Button variant="primary" size="sm" icon={<Share size={16} />} onClick={onExport}>
          {copyText("Export")}
        </Button>
        {utilities || (compact && roleBadge) ? (
          <div
            className={cn(
              "flex flex-wrap items-center gap-ui-8",
              mode === "live" && "max-sm:basis-full",
            )}
          >
            {compact ? roleBadge : null}
            {utilities ? (
              <div className="flex items-center gap-ui-4 sm:border-s sm:border-border-default sm:ps-ui-8">
                {utilities}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
