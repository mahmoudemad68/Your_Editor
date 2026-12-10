"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { InspectionJob, JobEventStream, JobStatusApi } from "../../job-contract";
import type { LibraryItem } from "../../media-library-contract";

/** Bind project events to a verified inspection job ID before updating a source. */
export function useLibraryInspection(
  projectId: string,
  items: readonly LibraryItem[] | null,
  api: JobStatusApi | undefined,
  stream: JobEventStream,
) {
  const [jobs, setJobs] = useState<Readonly<Record<string, InspectionJob>>>({});
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const action = useRef<AbortController | null>(null);
  const activeIds = (items ?? [])
    .filter((item) => item.inspectionStatus !== "completed")
    .map((item) => item.id)
    .join(",");
  useEffect(() => {
    if (!api || activeIds === "") return;
    const inspectionApi = api;
    const controller = new AbortController();
    let request: AbortController | undefined;
    function reload() {
      request?.abort();
      const current = new AbortController();
      request = current;
      const ids = activeIds.split(",");
      void (async () => {
        // Limit concurrent snapshots for projects with a large number of pending sources.
        for (let offset = 0; offset < ids.length && !current.signal.aborted; offset += 6) {
          await Promise.all(
            ids.slice(offset, offset + 6).map(async (id) => {
              try {
                const job = await inspectionApi.snapshot(projectId, id, current.signal);
                if (job && !current.signal.aborted && !controller.signal.aborted) {
                  setJobs((previous) => {
                    const existing = previous[id];
                    if (
                      existing &&
                      (existing.jobId === job.jobId
                        ? existing.sequence > job.sequence
                        : BigInt(existing.createdAt) > BigInt(job.createdAt))
                    )
                      return previous;
                    return { ...previous, [id]: job };
                  });
                }
              } catch {
                // The durable media status still describes this source.
              }
            }),
          );
        }
      })();
    }
    reload();
    const stop = stream.subscribe(projectId, {
      reconcile: reload,
      event(event) {
        if (event.jobType !== "media.inspect") return;
        if (event.kind === "state") reload();
      },
    });
    return () => {
      controller.abort();
      request?.abort();
      stop();
    };
  }, [api, activeIds, projectId, stream]);
  useEffect(() => () => action.current?.abort(), [projectId]);

  const retry = useCallback(
    async (id: string) => {
      if (!api || action.current) return;
      const request = new AbortController();
      action.current = request;
      setRetrying(id);
      setError(null);
      try {
        const job = await api.retry(projectId, id, request.signal);
        if (!request.signal.aborted) setJobs((previous) => ({ ...previous, [id]: job }));
      } catch {
        if (!request.signal.aborted) setError("Inspection could not be retried.");
      } finally {
        action.current = null;
        if (!request.signal.aborted) setRetrying(null);
      }
    },
    [api, projectId],
  );
  return { jobs, retry, retrying, error };
}
