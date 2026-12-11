"use client";

import { useCallback, useEffect, useState } from "react";
import type { EditorRender } from "../../editor-contract";
import type { JobEventStream } from "../../job-contract";
import type { ExportsPort } from "../../contracts/exports-port";
import { isExportId, isTerminalRender, type ExportMode } from "./export-model";

interface RenderSnapshot {
  job: EditorRender | null;
  progress: number | undefined;
  upcoming: { attempt: number; percentage: number } | null;
}

const emptySnapshot: RenderSnapshot = { job: null, progress: undefined, upcoming: null };

export function useRenderTracking({
  exports,
  stream,
  mode,
  projectId,
  jobId,
  initialJob,
}: {
  exports: ExportsPort;
  stream: JobEventStream;
  mode: ExportMode;
  projectId: string;
  jobId: string;
  initialJob?: EditorRender;
}) {
  const [snapshot, setSnapshot] = useState<RenderSnapshot>({
    ...emptySnapshot,
    job: initialJob ?? null,
  });
  const { job, progress } = snapshot;
  const [processingFailed, setProcessingFailed] = useState(false);
  const [issue, setIssue] = useState<"transient" | "access" | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const terminal = Boolean(job && isTerminalRender(job));
  const accessLost = issue === "access";

  const accept = useCallback(
    (next: EditorRender) => {
      if (next.jobId !== jobId) return;
      setSnapshot((previous) => {
        const current = previous.job;
        if (
          current &&
          (isTerminalRender(current) ||
            current.attempt > next.attempt ||
            Number(current.updatedAt) > Number(next.updatedAt))
        )
          return previous;
        return {
          job: next,
          progress:
            next.status !== "Running"
              ? undefined
              : previous.upcoming?.attempt === next.attempt
                ? previous.upcoming.percentage
                : current?.attempt === next.attempt
                  ? previous.progress
                  : undefined,
          upcoming:
            previous.upcoming && previous.upcoming.attempt > next.attempt
              ? previous.upcoming
              : null,
        };
      });
    },
    [jobId],
  );

  useEffect(() => {
    if (terminal || accessLost) return;
    if (!isExportId(mode, projectId) || !isExportId(mode, jobId)) {
      setIssue("access");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let needsRead = false;
    let sequence = -1;

    async function read() {
      if (signal.aborted) return;
      if (reading) {
        needsRead = true;
        return;
      }
      clearTimeout(timer);
      reading = true;
      try {
        const result = await exports.readRender(projectId, jobId, { signal });
        if (signal.aborted) return;
        switch (result.kind) {
          case "success":
            accept(result.data);
            setIssue(null);
            break;
          case "not-found":
          case "forbidden":
          case "unauthenticated":
            setSnapshot(emptySnapshot);
            setIssue("access");
            return;
          case "cancelled":
            break;
          default:
            setIssue("transient");
        }
      } catch {
        if (!signal.aborted) setIssue("transient");
      } finally {
        reading = false;
      }
      if (signal.aborted) return;
      if (needsRead) {
        needsRead = false;
        void read();
      } else {
        timer = setTimeout(() => void read(), mode === "demo" ? 120 : 1500);
      }
    }

    const stop = stream.subscribe(projectId, {
      event: (event) => {
        if (
          signal.aborted ||
          event.projectId !== projectId ||
          event.jobId !== jobId ||
          event.jobType !== "render.remotion" ||
          event.sequence <= sequence
        )
          return;
        sequence = event.sequence;
        if (event.kind === "progress") {
          setSnapshot((previous) => {
            const attempt = previous.job?.attempt;
            if (event.attempt === attempt) return { ...previous, progress: event.percentage };
            if (event.attempt < (attempt ?? 0) || event.attempt < (previous.upcoming?.attempt ?? 0))
              return previous;
            // Keep confirmed progress visible while the job read catches up to the next attempt.
            return {
              ...previous,
              upcoming: { attempt: event.attempt, percentage: event.percentage },
            };
          });
        } else {
          if (event.status === "Retrying") {
            setSnapshot((previous) =>
              previous.job?.attempt === event.attempt
                ? { ...previous, progress: undefined }
                : previous,
            );
          }
          if (event.status === "Failed" && event.reason === "processing_failed")
            setProcessingFailed(true);
          void read();
        }
      },
      reconcile: () => {
        setSnapshot((previous) => ({ ...previous, progress: undefined, upcoming: null }));
        void read();
      },
    });
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      stop();
    };
  }, [accept, accessLost, exports, jobId, mode, projectId, refreshCount, stream, terminal]);

  return {
    job,
    issue,
    processingFailed,
    progress: job?.status === "Running" ? progress : undefined,
    accept,
    refresh: () => {
      setIssue(null);
      setRefreshCount((count) => count + 1);
    },
  };
}
