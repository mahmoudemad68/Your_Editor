"use client";

import { useEffect, useState } from "react";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";
import type { RenderHistoryEntry } from "../../contracts/history-port";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { StatusBadge } from "../ui/badge";
import { useWorkspace } from "../workspace/workspace-provider";
import { exportCopy, exportDate, type ExportLocale } from "./export-copy";
import { isExportId } from "./export-model";
import { renderStatus } from "./render-activity";

export function RenderHistory({
  projectId,
  locale,
  unavailable,
  onSelect,
}: {
  projectId: string;
  locale: ExportLocale;
  unavailable: { title: string; description: string };
  onSelect: (jobId: string) => void;
}) {
  const { mode, history } = useWorkspace();
  const copy = exportCopy(locale);
  const demo = mode.kind === "demo";
  const available = history.availability.listRenders.available;
  const title = available ? copy.history : unavailable.title;
  const [result, setResult] = useState<CapabilityOutcome<readonly RenderHistoryEntry[]> | null>(
    null,
  );
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!available || !isExportId(mode.kind, projectId)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { signal } = controller;
    async function read() {
      try {
        const outcome = await history.listRenders(projectId, { signal });
        if (signal.aborted) return;
        setResult(outcome);
        if (
          outcome.kind === "success" &&
          outcome.data.some(
            ({ status }) => status === "Queued" || status === "Running" || status === "Retrying",
          )
        ) {
          timer = setTimeout(() => void read(), 1500);
        }
      } catch {
        if (!signal.aborted) setResult({ kind: "error", message: "", retryable: true });
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [available, history, mode.kind, projectId, reload]);

  return (
    <section aria-label={title}>
      <p className="ui-caption font-semibold tracking-wide text-text-secondary uppercase">
        {copy.projectExports}
      </p>
      <h2 tabIndex={-1} className="mt-ui-4 text-latin-heading-2 font-semibold tracking-tight">
        {title}
      </h2>
      {available && (
        <p className="ui-body mt-ui-4 text-text-secondary">
          {demo ? copy.sampleHistory : copy.historyDescription}
        </p>
      )}
      {!available ? (
        <Banner className="mt-ui-24" description={unavailable.description}>
          <p className="ui-body">{copy.activityLink}</p>
        </Banner>
      ) : !result ? (
        <p role="status" className="ui-body mt-ui-24">
          {copy.loadingProject}
        </p>
      ) : (demo && result.kind === "not-found") ||
        (result.kind === "success" && !result.data.length) ? (
        <p className="ui-body mt-ui-24 rounded-12 border border-line bg-surface p-ui-24 text-text-secondary">
          {result.kind === "not-found" ? copy.noSampleHistory : copy.emptyHistory}
        </p>
      ) : result.kind !== "success" ? (
        <Banner className="mt-ui-24" title={copy.statusUnavailable} variant="warning">
          <Button size="sm" className="mt-ui-8" onClick={() => setReload((count) => count + 1)}>
            {copy.tryAgain}
          </Button>
        </Banner>
      ) : (
        <ul className="mt-ui-24 divide-y divide-line rounded-12 border border-line bg-surface">
          {result.data.map((row) => {
            const status = renderStatus(row.status, locale);
            const time = exportDate(row.createdAt, locale, demo);
            return (
              <li
                key={row.jobId}
                className="flex flex-wrap items-center justify-between gap-ui-12 p-ui-16 sm:px-ui-24"
              >
                <div className="min-w-0">
                  <Button size="md" variant="ghost" onClick={() => onSelect(row.jobId)}>
                    {demo ? copy.sampleMp4 : copy.codec}
                    <span className="sr-only">
                      {" "}
                      <bdi>{row.jobId}</bdi>
                    </span>
                  </Button>
                  <p className="ui-caption break-all text-text-secondary">
                    <bdi>{row.jobId}</bdi> · <bdi>{row.timelineId}</bdi>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-ui-12">
                  {time && (
                    <time
                      dateTime={time.iso}
                      title={time.absolute}
                      className="ui-caption text-text-secondary"
                    >
                      {demo && <>{copy.sampleTime} · </>}
                      {time.display}
                    </time>
                  )}
                  <StatusBadge status={status.status} label={status.label} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
