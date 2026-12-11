"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InspectionJob, JobEventStream, JobStatusApi } from "../../job-contract";
import { MediaRequestQueue } from "./request-queue";

/** The stream identifies jobs, so obtain that mapping only for the current window. */
export function useLibraryInspection(
  projectId: string,
  api: JobStatusApi | undefined,
  stream: JobEventStream,
) {
  const [jobs, setJobs] = useState<Readonly<Record<string, InspectionJob>>>({});
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [queue] = useState(() => new MediaRequestQueue(4));
  const action = useRef<AbortController | null>(null);
  const snapshot = useRef<AbortController | null>(null);
  const windowKey = useRef("");
  const sampled = useRef(new Set<string>());

  const record = useCallback((id: string, job: InspectionJob) => {
    setJobs((previous) => {
      const existing = previous[id];
      if (
        existing &&
        (existing.jobId === job.jobId
          ? existing.sequence >= job.sequence
          : BigInt(existing.createdAt) > BigInt(job.createdAt))
      )
        return previous;
      return { ...previous, [id]: job };
    });
  }, []);

  const readWindow = useCallback(
    (force = false) => {
      if (!api || windowKey.current === "") return;
      snapshot.current?.abort();
      const controller = new AbortController();
      snapshot.current = controller;
      const { signal } = controller;
      for (const entry of windowKey.current.split(",")) {
        if (!force && sampled.current.has(entry)) continue;
        const id = entry.split(":")[0]!;
        void queue
          .run(signal, () => api.snapshot(projectId, id, signal))
          .then((job) => {
            if (signal.aborted) return;
            sampled.current.add(entry);
            if (job) record(id, job);
          })
          .catch(() => {
            // Durable source state remains available if an inspection read fails.
          });
      }
    },
    [api, projectId, queue, record],
  );

  useEffect(() => {
    setJobs({});
    sampled.current.clear();
    if (!api) return;
    let connected = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = stream.subscribe(projectId, {
      reconcile() {
        if (connected) {
          clearTimeout(timer);
          timer = setTimeout(() => readWindow(true), 250);
        }
        connected = true;
      },
      event(event) {
        if (event.jobType !== "media.inspect" || event.kind !== "state") return;
        setJobs((previous) => {
          const match = Object.entries(previous).find(([, job]) => job.jobId === event.jobId);
          if (!match || match[1].sequence >= event.sequence) return previous;
          const [id, job] = match;
          return {
            ...previous,
            [id]: {
              ...job,
              status: event.status,
              attempt: event.attempt,
              reason: event.reason ?? null,
              sequence: event.sequence,
            },
          };
        });
      },
    });
    return () => {
      clearTimeout(timer);
      stop();
      snapshot.current?.abort();
      action.current?.abort();
    };
  }, [api, projectId, readWindow, stream]);

  const observeWindow = useCallback(
    (key: string) => {
      windowKey.current = key;
      readWindow();
      return () => {
        windowKey.current = "";
        snapshot.current?.abort();
      };
    },
    [readWindow],
  );

  const retry = useCallback(
    async (id: string) => {
      if (!api || action.current) return false;
      const request = new AbortController();
      action.current = request;
      setRetrying(id);
      setError(null);
      try {
        const job = await api.retry(projectId, id, request.signal);
        if (request.signal.aborted) return false;
        record(id, job);
        return true;
      } catch {
        if (!request.signal.aborted) setError("Inspection could not be retried.");
        return false;
      } finally {
        action.current = null;
        if (!request.signal.aborted) setRetrying(null);
      }
    },
    [api, projectId, record],
  );
  return { jobs, retry, retrying, error, observeWindow, refreshWindow: readWindow };
}
