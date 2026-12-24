"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { JobEventStream, MediaJobApi, MediaJob } from "../../job-contract";
import { useMediaCopy } from "./copy";
import { MediaRequestQueue } from "./request-queue";
import { readSignal, SilenceTimer } from "./silence";

const UNMATCHED_EVENT_DELAY_MS = 500;
const INITIAL_DISCOVERY_BACKOFF_MS = 2_000;
const MAX_DISCOVERY_BACKOFF_MS = 30_000;
/** Covers a derivation whose job is not created yet, so that no event or silence reveals it. */
const MISSING_JOB_RECHECK_MS = 15_000;
type ReadMode = "unsampled" | "unbound" | "silent" | "reconnect" | "all";
/** `connection` is the one its latest snapshot request started under, once there is one. */
type Flight = { read: Promise<void>; connection?: AbortSignal };
type InspectionWindow = {
  key: string;
  controller: AbortController;
  inFlight: Map<string, Flight>;
  discoveryPending: Set<string>;
  backoff: Map<string, { delay: number; nextReadAt: number }>;
  silence: Map<string, SilenceTimer>;
  readSilent: (id: string) => void;
};

type JobSource = Parameters<MediaJobApi["snapshot"]>;
const jobKinds = {
  "media.inspect": {
    read: (api: MediaJobApi, ...source: JobSource) => api.snapshot(...source),
    retry: (api: MediaJobApi, ...source: JobSource) => api.retry(...source),
    retryFailed: "Inspection could not be retried.",
  },
  "media.derive": {
    read: (api: MediaJobApi, ...source: JobSource) => api.derivation(...source),
    retry: (api: MediaJobApi, ...source: JobSource) => api.retryDerivation(...source),
    retryFailed: "Preview preparation could not be retried.",
  },
} as const;

const isTerminal = (job: MediaJob) =>
  job.status === "Completed" || job.status === "Failed" || job.status === "Cancelled";

/** Whether `next` is newer than the known state. A terminal state is final for its job. */
function supersedes(next: MediaJob, known: MediaJob) {
  if (next.jobId !== known.jobId) return BigInt(next.createdAt) >= BigInt(known.createdAt);
  if (isTerminal(known)) return false;
  if (next.sequence !== known.sequence) return next.sequence > known.sequence;
  // An event lost before it was numbered leaves the durable sequence unchanged.
  return isTerminal(next) || BigInt(next.updatedAt) > BigInt(known.updatedAt);
}

/**
 * Keeps at most one silence timer per source, and only while its known job is active.
 * The timer is paused while the connection is interrupted.
 */
function watchSilence(
  current: InspectionWindow | null,
  id: string,
  job: MediaJob | undefined,
  news: boolean,
  interrupted: boolean,
) {
  if (!current || current.controller.signal.aborted) return;
  if (!job || isTerminal(job)) {
    current.silence.get(id)?.stop();
    current.silence.delete(id);
    return;
  }
  if (!current.key.split(",").some((entry) => entry.split(":")[0] === id)) return;
  let timer = current.silence.get(id);
  if (!timer) {
    timer = new SilenceTimer(() => current.readSilent(id), interrupted);
    current.silence.set(id, timer);
  }
  timer.restart(news);
}

/**
 * The stream identifies jobs, not sources, so obtain that mapping only for the current window.
 * Known jobs update in place. Unmatched events trigger a bounded, debounced discovery pass
 * for sources without a job in the current window. An active job that stays silent on an open
 * stream is read again, and `onRecovered` runs when that read finds the job already ended.
 * After an interruption, the reconnect reads each source in the window once.
 */
export function useLibraryInspection(
  projectId: string,
  api: MediaJobApi | undefined,
  stream: JobEventStream,
  /** `null` when nothing but the job itself has to be read again. */
  onRecovered: (() => void) | null,
  jobType: MediaJob["jobType"] = "media.inspect",
) {
  const copyText = useMediaCopy();
  const [jobs, setJobs] = useState<Readonly<Record<string, MediaJob>>>({});
  const [sampledIds, setSampledIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [queue] = useState(() => new MediaRequestQueue(4));
  const action = useRef<AbortController | null>(null);
  const observed = useRef<InspectionWindow | null>(null);
  // Aborted while the stream is interrupted. A listener that joins an open stream hears nothing.
  const connection = useRef(new AbortController());
  // The latest connection each source still has to be read under.
  const owed = useRef(new Map<string, AbortSignal>());
  const sampled = useRef(new Set<string>());
  const known = useRef<Readonly<Record<string, MediaJob>>>({});
  const sourceByJob = useRef(new Map<string, string>());
  const recovered = useRef(onRecovered);
  useEffect(() => {
    recovered.current = onRecovered;
  }, [onRecovered]);

  const record = useCallback((id: string, job: MediaJob) => {
    const existing = known.current[id];
    if (existing && !supersedes(job, existing)) return;
    if (existing) sourceByJob.current.delete(existing.jobId);
    sourceByJob.current.set(job.jobId, id);
    known.current = { ...known.current, [id]: job };
    setJobs(known.current);
  }, []);

  const readWindow = useCallback(
    (mode: ReadMode = "unsampled", only?: string) => {
      const current = observed.current;
      if (!api || !current?.key) return;
      const { signal } = current.controller;
      if (mode === "all" || mode === "reconnect") current.backoff.clear();
      const snapshot = (entry: string, id: string, mode: ReadMode, flight: Flight) => {
        const { signal: connected } = connection.current;
        return queue
          .run<MediaJob | null | undefined>(signal, async () => {
            // One of these that was still queued when the stream closed is left to the next open.
            if ((mode === "silent" || mode === "reconnect") && connected.aborted) return undefined;
            flight.connection = connection.current.signal;
            return jobKinds[jobType].read(api, projectId, id, readSignal(signal));
          })
          .then((job) => {
            if (signal.aborted || job === undefined) return;
            sampled.current.add(entry);
            if (job) {
              current.backoff.delete(entry);
              const previous = known.current[id];
              record(id, job);
              if (previous && !isTerminal(previous) && isTerminal(known.current[id]!))
                recovered.current?.();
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
      };
      const isOwed = (id: string) => {
        const { signal: connected } = connection.current;
        return !connected.aborted && owed.current.get(id) === connected;
      };
      const start = (entry: string, id: string, mode: ReadMode) => {
        const before = known.current[id];
        const flight: Flight = { read: Promise.resolve() };
        const inFlight = current.inFlight.get(entry);
        // An earlier read may have started before job creation. Wait for it and check once
        // more if it found no job. Only an event batch can schedule this follow-up.
        if (inFlight) current.discoveryPending.add(entry);
        const request = inFlight
          ? inFlight.read.then(async () => {
              if (!signal.aborted && !Object.hasOwn(known.current, id))
                await snapshot(entry, id, mode, flight);
            })
          : snapshot(entry, id, mode, flight);
        flight.read = request.finally(() => {
          if (current.inFlight.get(entry) !== flight) return;
          current.inFlight.delete(entry);
          current.discoveryPending.delete(entry);
          watchSilence(
            current,
            id,
            known.current[id],
            known.current[id] !== before,
            connection.current.signal.aborted,
          );
          // A window that has ended leaves the read owed, for the next window with this source.
          if (signal.aborted) return;
          // A read from before the latest open may have missed what the interruption hid. If the
          // stream has closed again, the next open asks for the read itself.
          if (isOwed(id) && flight.connection !== owed.current.get(id))
            start(entry, id, "reconnect");
          else owed.current.delete(id);
        });
        current.inFlight.set(entry, flight);
      };
      for (const entry of current.key.split(",")) {
        const id = entry.split(":")[0]!;
        if (
          (only !== undefined && id !== only) ||
          (mode === "unsampled" && sampled.current.has(entry) && !isOwed(id)) ||
          (mode === "unbound" &&
            (Object.hasOwn(known.current, id) ||
              (current.backoff.get(entry)?.nextReadAt ?? 0) > Date.now()))
        )
          continue;
        if (mode === "all" || mode === "reconnect") owed.current.set(id, connection.current.signal);
        if (
          current.inFlight.has(entry) &&
          (mode !== "unbound" || current.discoveryPending.has(entry))
        )
          continue;
        start(entry, id, mode);
      }
    },
    [api, jobType, projectId, queue, record],
  );

  useEffect(() => {
    known.current = {};
    sourceByJob.current.clear();
    setJobs(known.current);
    sampled.current.clear();
    owed.current.clear();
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
    let joining = true;
    if (connection.current.signal.aborted) connection.current = new AbortController();
    const stop = stream.subscribe(projectId, {
      reconcile() {
        if (connection.current.signal.aborted) connection.current = new AbortController();
        for (const timer of observed.current?.silence.values() ?? []) timer.resume();
        if (connected) {
          clearTimeout(reconnect);
          reconnect = setTimeout(() => readWindow("reconnect"), 250);
        }
        connected = true;
      },
      interrupted() {
        // Losing a connection that was open before this listener joined also needs a reconcile.
        if (!joining) connected = true;
        clearTimeout(reconnect);
        connection.current.abort();
        for (const timer of observed.current?.silence.values() ?? []) timer.pause();
      },
      event(event) {
        if (event.jobType !== jobType) return;
        const id = sourceByJob.current.get(event.jobId);
        const job = id === undefined ? undefined : known.current[id];
        if (!id || !job) {
          unmatched ??= setTimeout(discoverJobs, UNMATCHED_EVENT_DELAY_MS);
          return;
        }
        if (event.kind === "state")
          record(id, {
            ...job,
            status: event.status,
            attempt: event.attempt,
            reason: event.reason ?? null,
            sequence: event.sequence,
          });
        watchSilence(observed.current, id, known.current[id], true, false);
      },
    });
    joining = false;
    return () => {
      clearTimeout(reconnect);
      clearTimeout(unmatched);
      stop();
      action.current?.abort();
    };
  }, [api, jobType, projectId, readWindow, record, stream]);

  const observeWindow = useCallback(
    (key: string) => {
      const current: InspectionWindow = {
        key,
        controller: new AbortController(),
        inFlight: new Map(),
        discoveryPending: new Set<string>(),
        backoff: new Map(),
        silence: new Map(),
        readSilent: (id) => readWindow("silent", id),
      };
      observed.current = current;
      readWindow();
      // Jobs known from an earlier window are not sampled again, so watch them from here.
      for (const id of Object.keys(known.current))
        watchSilence(current, id, known.current[id], true, connection.current.signal.aborted);
      return () => {
        current.controller.abort();
        for (const timer of current.silence.values()) timer.stop();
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
        const job = await jobKinds[jobType].retry(api, projectId, id, request.signal);
        if (request.signal.aborted) return false;
        record(id, job);
        watchSilence(
          observed.current,
          id,
          known.current[id],
          true,
          connection.current.signal.aborted,
        );
        return true;
      } catch {
        if (!request.signal.aborted) setError(copyText(jobKinds[jobType].retryFailed));
        return false;
      } finally {
        action.current = null;
        if (!request.signal.aborted) setRetrying(null);
      }
    },
    [api, jobType, projectId, record, copyText],
  );
  const refreshWindow = useCallback(() => readWindow("all"), [readWindow]);
  /** Reads one source again, unless the stream is interrupted: then the reconnect reads it. */
  const recheck = useCallback((id: string) => readWindow("silent", id), [readWindow]);
  return { jobs, sampledIds, retry, retrying, error, observeWindow, refreshWindow, recheck };
}

/**
 * Keeps the derivation jobs of `waiting` sources current until each one ends. `onPrepared` reloads
 * the sources, whose previews appear only in their own rows.
 */
export function useDerivationWatch(
  derivation: Pick<ReturnType<typeof useLibraryInspection>, "jobs" | "observeWindow" | "recheck">,
  waiting: readonly string[],
  onPrepared: () => void,
) {
  const { jobs, observeWindow, recheck } = derivation;
  const status = (id: string) => jobs[id]?.status;
  const key = waiting
    .map((id) => `${id}:derive`)
    .sort()
    .join(",");
  const prepared = waiting
    .filter((id) => status(id) === "Completed")
    .sort()
    .join(",");
  const missing = waiting
    .filter((id) => !jobs[id])
    .sort()
    .join(",");
  const reload = useRef(onPrepared);
  reload.current = onPrepared;
  useEffect(() => observeWindow(key), [observeWindow, key]);
  useEffect(() => {
    if (!missing) return;
    const timer = setInterval(() => missing.split(",").forEach(recheck), MISSING_JOB_RECHECK_MS);
    return () => clearInterval(timer);
  }, [missing, recheck]);
  useEffect(() => {
    if (prepared) reload.current();
  }, [prepared]);
}
