"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InspectionJob, JobEventStream, JobStatusApi } from "../../job-contract";
import { useMediaCopy } from "./copy";
import { MediaRequestQueue } from "./request-queue";

const UNMATCHED_EVENT_DELAY_MS = 500;
const INITIAL_DISCOVERY_BACKOFF_MS = 2_000;
const MAX_DISCOVERY_BACKOFF_MS = 30_000;
type ReadMode = "unsampled" | "unbound" | "all";
type InspectionWindow = {
  key: string;
  controller: AbortController;
  inFlight: Map<string, Promise<void>>;
  discoveryPending: Set<string>;
  backoff: Map<string, { delay: number; nextReadAt: number }>;
};

/**
 * The stream identifies jobs, not sources, so obtain that mapping only for the current window.
 * Known jobs update in place. Unmatched events trigger a bounded, debounced discovery pass
 * for sources without a job in the current window.
 */
export function useLibraryInspection(
  projectId: string,
  api: JobStatusApi | undefined,
  stream: JobEventStream,
) {
  const copyText = useMediaCopy();
  const [jobs, setJobs] = useState<Readonly<Record<string, InspectionJob>>>({});
  const [sampledIds, setSampledIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [queue] = useState(() => new MediaRequestQueue(4));
  const action = useRef<AbortController | null>(null);
  const observed = useRef<InspectionWindow | null>(null);
  const sampled = useRef(new Set<string>());
  const known = useRef<Readonly<Record<string, InspectionJob>>>({});
  const sourceByJob = useRef(new Map<string, string>());

  const record = useCallback((id: string, job: InspectionJob) => {
    const existing = known.current[id];
    if (
      existing &&
      (existing.jobId === job.jobId
        ? existing.sequence >= job.sequence
        : BigInt(existing.createdAt) > BigInt(job.createdAt))
    )
      return;
    if (existing) sourceByJob.current.delete(existing.jobId);
    sourceByJob.current.set(job.jobId, id);
    known.current = { ...known.current, [id]: job };
    setJobs(known.current);
  }, []);

  const readWindow = useCallback(
    (mode: ReadMode = "unsampled") => {
      const current = observed.current;
      if (!api || !current?.key) return;
      const { signal } = current.controller;
      if (mode === "all") current.backoff.clear();
      const snapshot = (entry: string, id: string) =>
        queue
          .run(signal, () => api.snapshot(projectId, id, signal))
          .then((job) => {
            if (signal.aborted) return;
            sampled.current.add(entry);
            if (job) {
              current.backoff.delete(entry);
              record(id, job);
            }
            setSampledIds((previous) => (previous.has(id) ? previous : new Set([...previous, id])));
          })
          .catch(() => {
            // Durable source state remains available if an inspection read fails.
          })
          .then(() => {
            if (mode !== "unbound" || signal.aborted || Object.hasOwn(known.current, id)) return;
            const previous = current.backoff.get(entry);
            const delay = previous
              ? Math.min(previous.delay * 2, MAX_DISCOVERY_BACKOFF_MS)
              : INITIAL_DISCOVERY_BACKOFF_MS;
            current.backoff.set(entry, { delay, nextReadAt: Date.now() + delay });
          });
      for (const entry of current.key.split(",")) {
        const id = entry.split(":")[0]!;
        if (
          (mode === "unsampled" && sampled.current.has(entry)) ||
          (mode === "unbound" &&
            (Object.hasOwn(known.current, id) ||
              (current.backoff.get(entry)?.nextReadAt ?? 0) > Date.now()))
        )
          continue;
        const inFlight = current.inFlight.get(entry);
        if (inFlight && (mode !== "unbound" || current.discoveryPending.has(entry))) continue;

        // An earlier read may have started before job creation. Wait for it and check once
        // more if it found no job. Only an event batch can schedule this follow-up.
        let request: Promise<void>;
        if (inFlight) {
          current.discoveryPending.add(entry);
          request = inFlight.then(async () => {
            if (!signal.aborted && !Object.hasOwn(known.current, id)) await snapshot(entry, id);
          });
        } else {
          request = snapshot(entry, id);
        }
        const tracked = request.finally(() => {
          if (current.inFlight.get(entry) !== tracked) return;
          current.inFlight.delete(entry);
          current.discoveryPending.delete(entry);
        });
        current.inFlight.set(entry, tracked);
      }
    },
    [api, projectId, queue, record],
  );

  useEffect(() => {
    known.current = {};
    sourceByJob.current.clear();
    setJobs(known.current);
    sampled.current.clear();
    setSampledIds(new Set());
    setRetrying(null);
    setError(null);
    if (!api) return;
    let connected = false;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let unmatched: ReturnType<typeof setTimeout> | undefined;
    const discoverJobs = () => {
      unmatched = undefined;
      readWindow("unbound");
    };
    const stop = stream.subscribe(projectId, {
      reconcile() {
        if (connected) {
          clearTimeout(reconnect);
          reconnect = setTimeout(() => readWindow("all"), 250);
        }
        connected = true;
      },
      event(event) {
        if (event.jobType !== "media.inspect") return;
        const id = sourceByJob.current.get(event.jobId);
        const job = id === undefined ? undefined : known.current[id];
        if (!id || !job) {
          unmatched ??= setTimeout(discoverJobs, UNMATCHED_EVENT_DELAY_MS);
          return;
        }
        if (event.kind !== "state") return;
        record(id, {
          ...job,
          status: event.status,
          attempt: event.attempt,
          reason: event.reason ?? null,
          sequence: event.sequence,
        });
      },
    });
    return () => {
      clearTimeout(reconnect);
      clearTimeout(unmatched);
      stop();
      action.current?.abort();
    };
  }, [api, projectId, readWindow, record, stream]);

  const observeWindow = useCallback(
    (key: string) => {
      const current = {
        key,
        controller: new AbortController(),
        inFlight: new Map<string, Promise<void>>(),
        discoveryPending: new Set<string>(),
        backoff: new Map(),
      };
      observed.current = current;
      readWindow();
      return () => {
        current.controller.abort();
        if (observed.current === current) observed.current = null;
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
        if (!request.signal.aborted) setError(copyText("Inspection could not be retried."));
        return false;
      } finally {
        action.current = null;
        if (!request.signal.aborted) setRetrying(null);
      }
    },
    [api, projectId, record, copyText],
  );
  const refreshWindow = useCallback(() => readWindow("all"), [readWindow]);
  return { jobs, sampledIds, retry, retrying, error, observeWindow, refreshWindow };
}
