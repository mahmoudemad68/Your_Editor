"use client";

import { useEditorCopy } from "./copy";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type {
  HistoryPort,
  RenderHistoryEntry,
  RunHistoryEntry,
} from "../../contracts/history-port";
import type { EditorRender, EditorTimeline } from "../../editor-contract";
import type { ExportLocale } from "../export/export-copy";
import { ExportFlow } from "../export/export-flow";
import type { ExportBlocker, RenderState } from "../export/export-model";
import { displayText } from "../text/display-text";
import { contentLanguage } from "../text/content-language";
import { Button } from "../ui/button";
import type { EditIntent } from "./edit-guard";

function ActivityList({
  mode,
  history,
  projectId,
  refreshKey,
}: {
  mode: "live" | "demo";
  history: HistoryPort | null;
  projectId: string;
  /** Changes when a job or the saved state changes, so the list reads the history again. */
  refreshKey: string;
}) {
  const copyText = useEditorCopy();
  const [renders, setRenders] = useState<readonly RenderHistoryEntry[] | null>(null);
  const [runs, setRuns] = useState<readonly RunHistoryEntry[] | null>(null);
  const available = Boolean(
    history?.availability.listRenders.available && history.availability.listRuns.available,
  );
  useEffect(() => {
    if (!history || !available) return;
    const controller = new AbortController();
    void Promise.all([
      history.listRenders(projectId, { signal: controller.signal }),
      history.listRuns(projectId, { signal: controller.signal }),
    ]).then(([renderOutcome, runOutcome]) => {
      if (controller.signal.aborted) return;
      if (renderOutcome.kind === "success") setRenders(renderOutcome.data);
      if (runOutcome.kind === "success") setRuns(runOutcome.data.runs);
    });
    return () => controller.abort();
  }, [history, available, projectId, refreshKey]);
  if (!available)
    return (
      <p className="ui-caption text-text-secondary">
        {copyText(
          "Project activity history is not available yet. The current export stays listed here.",
        )}
      </p>
    );
  // Demo history only ever holds simulated work; say so on every entry.
  const kind = (label: string) =>
    mode === "demo" ? copyText("{kind} (simulated)", { kind: copyText(label) }) : copyText(label);
  const entries = [
    // A run summary is run content: isolate it so it keeps its own direction (QA-UII1-4).
    ...(runs ?? [])
      .filter((run) => !run.archived)
      .map((run) => (
        <>
          {kind("Plan")} ·{" "}
          <bdi dir="auto" lang={contentLanguage(run.summary)}>
            {displayText(run.summary)}
          </bdi>{" "}
          · {copyText(run.status)}
        </>
      )),
    ...(renders ?? []).map((render) => `${kind("Render")} · ${copyText(render.status)}`),
  ];
  return entries.length === 0 ? (
    <p className="ui-caption text-text-secondary">
      {copyText("No activity in this sample workspace yet.")}
    </p>
  ) : (
    <ul aria-label={copyText("Recent activity")} className="grid gap-ui-4 text-sm">
      {entries.map((entry, index) => (
        <li key={index} className="rounded-6 bg-surface-raised px-ui-8 py-ui-4">
          {entry}
        </li>
      ))}
    </ul>
  );
}

/**
 * The editor's activity drawer. Rendering goes through the shared export flow (UI-05 H): the
 * render button opens the export dialog for the saved timeline, the dialog applies the editor's
 * blockers, and the tracked job appears in the drawer body. The body stays mounted while the
 * drawer is closed, so cancellation and the receipt keep their state.
 */
export function ActivityDrawer({
  mode,
  available,
  projectId,
  projectName,
  stored,
  canRender,
  blockers,
  locale,
  history,
  open,
  onOpenChange,
  guard,
  renderState,
  onRenderStateChange,
  onConflict,
  overlay,
  sectionRef,
  minBlockSize,
  renderButtonRef,
}: {
  mode: "live" | "demo";
  /** False outside a workspace, where no export port exists. */
  available: boolean;
  projectId: string;
  projectName: string;
  /** The persisted timeline. Exports only ever use the saved state. */
  stored: EditorTimeline | null;
  canRender: boolean;
  blockers: readonly ExportBlocker[];
  locale: ExportLocale;
  history: HistoryPort | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The editor's single editing guard: why an intent cannot run, or null. */
  guard: (intent: EditIntent) => string | null;
  renderState: RenderState;
  onRenderStateChange: (state: RenderState) => void;
  onConflict: () => void;
  /**
   * Show the open body above the timeline instead of in the column, so a tracked export (the
   * full UI-05 H activity) never squeezes the fixed-height editor. The mobile editor scrolls.
   */
  overlay: boolean;
  sectionRef?: React.Ref<HTMLElement>;
  minBlockSize?: number | undefined;
  renderButtonRef?: React.Ref<HTMLButtonElement>;
}) {
  const copyText = useEditorCopy();
  const active = renderState === "active";
  const [lastJob, setLastJob] = useState<string | null>(null);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const renderReasonId = useId();
  const renderReason = stored ? guard("render") : null;
  // An export that is rendering is not a reason to hide: the job section below shows it.
  const visibleRenderReason = active ? null : renderReason;
  const accepted = useCallback(
    (job: EditorRender) => {
      setLastJob(job.jobId);
      onOpenChange(true);
    },
    [onOpenChange],
  );
  const base = mode === "demo" ? "/demo/projects" : "/projects";
  const toggleId = useId();

  return (
    <section
      ref={sectionRef}
      style={{ minBlockSize }}
      aria-label={copyText("Activity and exports")}
      className="relative border-t border-border-default bg-surface"
    >
      <div className="flex flex-wrap items-center gap-ui-8 px-ui-12 py-ui-4">
        <Button
          id={toggleId}
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls="editor-activity-body"
          icon={open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          onClick={() => onOpenChange(!open)}
        >
          {copyText("Activity & exports")}
        </Button>
        <span className="ui-caption text-text-secondary">
          {active
            ? copyText(mode === "demo" ? "Simulated export in progress" : "Export in progress")
            : copyText("No active jobs")}
        </span>
        {stored && available ? (
          <div className="ms-auto flex flex-wrap items-center gap-ui-8 [&>[role=status]]:basis-full">
            <ExportFlow
              projectId={projectId}
              projectName={projectName}
              timeline={stored}
              canRender={canRender}
              blockers={blockers}
              locale={locale}
              historyHref={`${base}/${encodeURIComponent(projectId)}/renders`}
              onRenderAccepted={accepted}
              onRenderStateChange={onRenderStateChange}
              onConflict={onConflict}
              trigger={(show) => (
                <Button
                  ref={renderButtonRef}
                  disabled={Boolean(renderReason)}
                  aria-describedby={renderReason ? renderReasonId : undefined}
                  aria-haspopup="dialog"
                  onClick={show}
                >
                  {copyText("Render saved timeline")}
                </Button>
              )}
              renderActivity={(activity) => (body ? createPortal(activity, body) : null)}
            />
          </div>
        ) : null}
        {renderReason ? (
          <p
            id={renderReasonId}
            className={
              visibleRenderReason ? "ui-caption basis-full text-end text-text-secondary" : "sr-only"
            }
          >
            {renderReason}
          </p>
        ) : null}
      </div>
      <div
        id="editor-activity-body"
        hidden={!open}
        onKeyDown={(event) => {
          if (!overlay || event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          onOpenChange(false);
          document.getElementById(toggleId)?.focus();
        }}
        className={
          overlay
            ? "absolute inset-x-0 bottom-full z-30 grid max-h-[min(60dvh,34rem)] gap-ui-12 overflow-y-auto overscroll-contain border-t border-border-default bg-surface p-ui-12 shadow-ui-lg"
            : "grid gap-ui-12 px-ui-12 pb-ui-12"
        }
      >
        <div ref={setBody} className="empty:hidden" />
        {lastJob ? null : (
          <p className="ui-caption text-text-secondary">
            {!available
              ? copyText("Rendering is available in the project workspace.")
              : stored
                ? copyText(
                    "Render the saved timeline to create an export. Rendering uses the saved state only.",
                  )
                : copyText("Create a timeline to render an export.")}
          </p>
        )}
        <ActivityList
          mode={mode}
          history={history}
          projectId={projectId}
          refreshKey={`${lastJob ?? ""}:${active}:${stored?.stateSha256 ?? ""}`}
        />
      </div>
    </section>
  );
}
