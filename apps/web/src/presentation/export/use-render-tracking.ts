"use client";

import { useCallback, useEffect, useState } from "react";
import type { EditorRender } from "../../editor-contract";
import type { JobEventStream } from "../../job-contract";
import type { ExportsPort } from "../../contracts/exports-port";
import { isExportId, isTerminalRender, type ExportMode } from "./export-model";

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
  const [job, setJob] = useState<EditorRender | null>(initialJob ?? null);
  const [progress, setProgress] = useState<{ attempt: number; percentage: number } | null>(null);
  const [processingFailed, setProcessingFailed] = useState(false);
  const [issue, setIssue] = useState<"transient" | "access" | null>(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const terminal = Boolean(job && isTerminalRender(job));
  const accessLost = issue === "access";

  const accept = useCallback(
    (next: EditorRender) => {
      if (next.jobId !== jobId) return;
      setJob((previous) => {
        if (
          previous &&
          (isTerminalRender(previous) ||
            previous.attempt > next.attempt ||
            Number(previous.updatedAt) > Number(next.updatedAt))
        )
          return previous;
        return next;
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
            setJob(null);
            setProgress(null);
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
          setProgress({ attempt: event.attempt, percentage: event.percentage });
        } else {
          if (event.status === "Retrying") setProgress(null);
          if (event.status === "Failed" && event.reason === "processing_failed")
            setProcessingFailed(true);
          void read();
        }
      },
      reconcile: () => {
        setProgress(null);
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
    progress:
      job?.status === "Running" && progress?.attempt === job.attempt
        ? progress.percentage
        : undefined,
    accept,
    refresh: () => {
      setIssue(null);
      setRefreshCount((count) => count + 1);
    },
  };
}
