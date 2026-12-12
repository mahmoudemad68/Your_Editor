"use client";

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
import { DEMO_LABEL } from "../../contracts/workspace-mode";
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
  saveState,
  version,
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
  saveState: SaveState;
  version: string | null;
  undo: { disabled: boolean; reason: string | null; run: () => void };
  redo: { disabled: boolean; reason: string | null; run: () => void };
  onReload: (() => void) | null;
  reloadDisabled: boolean;
  onPreview: () => void;
  onExport: () => void;
  /** The workspace's global controls: command palette, shortcuts, notifications, activity. */
  utilities?: ReactNode;
}) {
  const save = SAVE[saveState];
  return (
    <section
      aria-label="Project bar"
      className="flex flex-wrap items-center gap-x-ui-12 gap-y-ui-4 border-b border-border-default bg-surface px-ui-12 py-ui-8"
    >
      <Clapperboard size={20} aria-hidden="true" className="shrink-0 text-text-secondary" />
      <Breadcrumb
        label="Breadcrumb"
        className="xl:flex-1"
        items={[
          { label: mode === "demo" ? "Demo" : "Projects", href: mode === "demo" ? "/demo" : "/" },
          { label: <bdi dir="auto">{projectName}</bdi>, href: backHref },
          { label: "Editor" },
        ]}
      />
      <div className="flex flex-wrap items-center gap-x-ui-12 gap-y-ui-4">
        {/* Size this grid for both badges so loading the timeline cannot change flex wrapping. */}
        <span className="grid justify-items-start">
          <span role="status" className={cn(saveBadge, save.className)}>
            {save.icon ? <span aria-hidden="true">{save.icon}</span> : null}
            {save.label}
          </span>
          {[SAVE.loading.label, SAVE.saved.label].map((label) => (
            <span key={label} aria-hidden="true" className={cn(saveBadge, "invisible")}>
              <span className="size-[14px]" />
              {label}
            </span>
          ))}
        </span>
        {/* Reserve the same space before the timeline is available. */}
        <span
          aria-hidden={!version || undefined}
          className={cn(
            "ui-caption timecode hidden text-text-muted 2xl:inline",
            !version && "invisible",
          )}
          title={version ? "Saved timeline state" : undefined}
        >
          {mode === "demo" ? "Sample state" : "State"} {version ?? "00000000"}
        </span>
        <Button
          variant="ghost"
          size="sm"
          aria-hidden={!onReload || undefined}
          className={onReload ? undefined : "invisible"}
          disabled={!onReload || reloadDisabled}
          onClick={onReload ?? undefined}
        >
          <span>
            Reload<span className="max-xl:sr-only"> saved timeline</span>
          </span>
        </Button>
      </div>
      <div className="ms-auto flex flex-wrap items-center gap-ui-8">
        {mode === "demo" ? (
          <Badge tone="warning" title={DEMO_LABEL}>
            Demo · simulated
          </Badge>
        ) : null}
        {/* Project details load independently; keep the controls in place when the role arrives. */}
        <span className="grid justify-items-start">
          {role ? (
            <Badge tone="neutral" className="col-start-1 row-start-1">
              {role[0]!.toUpperCase() + role.slice(1)}
            </Badge>
          ) : null}
          {["Owner", "Editor", "Viewer"].map((label) => (
            <Badge
              key={label}
              tone="neutral"
              aria-hidden="true"
              className="invisible col-start-1 row-start-1"
            >
              {label}
            </Badge>
          ))}
        </span>
        <HistoryButton
          label="Undo"
          shortcut="Ctrl+Z"
          keys="Control+Z Meta+Z"
          icon={<Undo2 size={16} />}
          action={undo}
        />
        <HistoryButton
          label="Redo"
          shortcut="Ctrl+Shift+Z"
          keys="Control+Shift+Z Meta+Shift+Z"
          icon={<Redo2 size={16} />}
          action={redo}
        />
        <Button variant="ghost" size="sm" icon={<Eye size={16} />} onClick={onPreview}>
          <span className="max-xl:sr-only">Preview</span>
        </Button>
        <Button variant="primary" size="sm" icon={<Share size={16} />} onClick={onExport}>
          Export
        </Button>
        {utilities ? (
          <div className="flex items-center gap-ui-4 sm:border-s sm:border-border-default sm:ps-ui-8">
            {utilities}
          </div>
        ) : null}
      </div>
    </section>
  );
}
