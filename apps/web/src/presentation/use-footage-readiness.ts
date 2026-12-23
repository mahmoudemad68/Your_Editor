"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LibraryItem } from "../media-library-contract";
import { mediaReadiness } from "./media/readiness";
import { useWorkspace } from "./workspace/workspace-provider";

const POLL_MS = 5_000;
const EVENT_DELAY_MS = 250;

export type CheckStatus = "waiting" | "working" | "done" | "failed";

export interface FootageReadiness {
  readonly videos: readonly LibraryItem[];
  readonly selected: LibraryItem | null;
  readonly upload: CheckStatus;
  readonly prepare: CheckStatus;
  readonly analysis: CheckStatus;
  /** The last status read failed. The next one is already scheduled. */
  readonly stale: boolean;
}

const WAITING: FootageReadiness = {
  videos: [],
  selected: null,
  upload: "waiting",
  prepare: "waiting",
  analysis: "waiting",
  stale: false,
};

/**
 * Follows a project's footage until its speech analysis is complete. Job events trigger a read; a
 * slow poll covers analysis jobs and gaps in the event stream.
 */
export function useFootageReadiness(projectId: string, mediaId: string | null) {
  const { media, analysis, jobs, jobEvents } = useWorkspace();
  const [readiness, setReadiness] = useState(WAITING);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let again = false;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void read(), delay);
    };

    /** Returns true when nothing further can change. */
    async function check(): Promise<boolean> {
      const library = await media.listMedia(projectId, { signal });
      if (signal.aborted) return true;
      if (!library.ok) throw new Error("Library unavailable.");
      const videos = library.data
        .filter((item) => item.kind === "video")
        .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
      const selected = videos.find((item) => item.id === mediaId) ?? videos[0] ?? null;
      const next = { ...WAITING, videos, selected };
      if (!selected) {
        setReadiness(next);
        return false;
      }
      // The row stays pending when inspection runs out of retries; only its job records that.
      const job =
        selected.inspectionStatus === "completed" || selected.validationStatus === "rejected"
          ? null
          : await jobs.snapshot(projectId, selected.id, signal);
      if (signal.aborted) return true;
      const prepared = mediaReadiness(selected, job);
      if (prepared !== "ready") {
        setReadiness({
          ...next,
          upload: "done",
          prepare: prepared === "failed" ? "failed" : "working",
        });
        return false;
      }
      const overview = await analysis.readOverview(projectId, selected.id, { signal });
      if (signal.aborted) return true;
      if (overview.kind !== "success" && overview.kind !== "not-found")
        throw new Error("Analysis unavailable.");
      const transcript =
        overview.kind === "success" ? overview.data.transcript.status : "not_available";
      const status =
        transcript === "completed" ? "done" : transcript === "failed" ? "failed" : "working";
      setReadiness({ ...next, upload: "done", prepare: "done", analysis: status });
      return status === "done";
    }

    async function read() {
      if (signal.aborted) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      again = false;
      let settled = false;
      try {
        settled = await check();
      } catch {
        if (!signal.aborted) setReadiness((previous) => ({ ...previous, stale: true }));
      }
      reading = false;
      if (signal.aborted) return;
      if (again) void read();
      else if (!settled) schedule(POLL_MS);
    }

    refresh.current = () => void read();
    const stop = jobEvents.subscribe(projectId, {
      event: (event) => {
        if (event.kind === "state") schedule(EVENT_DELAY_MS);
      },
      reconcile: () => undefined,
    });
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      stop();
    };
  }, [analysis, jobEvents, jobs, media, mediaId, projectId]);

  // A newly chosen video is not ready until it has been read itself.
  const chosen =
    mediaId !== null && readiness.selected?.id !== mediaId
      ? readiness.videos.find((item) => item.id === mediaId)
      : undefined;
  return {
    readiness: chosen
      ? {
          ...readiness,
          selected: chosen,
          prepare: "working" as const,
          analysis: "waiting" as const,
        }
      : readiness,
    refresh: useCallback(() => refresh.current(), []),
  };
}
