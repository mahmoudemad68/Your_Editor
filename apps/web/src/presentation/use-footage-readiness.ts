"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SilenceMeasurement } from "../contracts/analysis-port";
import type { DerivationJob, InspectionJob } from "../job-contract";
import type { LibraryItem } from "../media-library-contract";
import { awaitsDerivation, derivationStopped, mediaReadiness } from "./media/readiness";
import { useWorkspace } from "./workspace/workspace-provider";

const POLL_MS = 5_000;
const EVENT_DELAY_MS = 250;
/** Bounds one job request, so a response that never arrives cannot end the reads. */
const JOB_TIMEOUT_MS = 15_000;

/** `unavailable` is final and does not block the edit, unlike `failed`. */
export type CheckStatus = "waiting" | "working" | "done" | "failed" | "unavailable";

export interface FootageReadiness {
  readonly videos: readonly LibraryItem[];
  readonly selected: LibraryItem | null;
  readonly upload: CheckStatus;
  readonly prepare: CheckStatus;
  readonly analysis: CheckStatus;
  /** Ends separately from `analysis`. Without it an AI edit skips the hesitation cleanup. */
  readonly silence: CheckStatus;
  /** `prepare` failed only because the preview and audio job ended without them. */
  readonly unprepared: boolean;
  /** The last status read failed. The next one is already scheduled. */
  readonly stale: boolean;
}

const SILENCE_STATUS = {
  pending: "working",
  measured: "done",
  unavailable: "unavailable",
} as const satisfies Record<SilenceMeasurement, CheckStatus>;

const WAITING: FootageReadiness = {
  videos: [],
  selected: null,
  upload: "waiting",
  prepare: "waiting",
  analysis: "waiting",
  silence: "waiting",
  unprepared: false,
  stale: false,
};

/**
 * Follows a project's footage until its speech and silence analysis is complete. Job events trigger
 * a read; a slow poll covers analysis jobs, gaps in the event stream and a retry after a failure.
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
      // A validated row without previews is the same: only the derivation job records its failure.
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(JOB_TIMEOUT_MS)]);
      const inspecting =
        selected.inspectionStatus !== "completed" && selected.validationStatus !== "rejected";
      let inspection: InspectionJob | null = null;
      let derivation: DerivationJob | null = null;
      try {
        if (inspecting) inspection = await jobs.snapshot(projectId, selected.id, bounded);
        else if (awaitsDerivation(selected))
          derivation = await jobs.derivation(projectId, selected.id, bounded);
      } catch (error) {
        // The upload itself is known. Keep an earlier answer about the same video.
        if (!signal.aborted)
          setReadiness((previous) =>
            previous.selected?.id === selected.id
              ? previous
              : { ...next, upload: "done", prepare: "working" },
          );
        throw error;
      }
      if (signal.aborted) return true;
      const prepared = mediaReadiness(selected, { inspection, derivation });
      if (prepared !== "ready") {
        setReadiness({
          ...next,
          upload: "done",
          prepare: prepared === "failed" ? "failed" : "working",
          unprepared: derivationStopped(selected, derivation),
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
      const silence =
        SILENCE_STATUS[overview.kind === "success" ? overview.data.silence : "pending"];
      setReadiness({ ...next, upload: "done", prepare: "done", analysis: status, silence });
      return status === "done" && silence === "done";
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

  /** Resolves to false when the retry was refused, for example because another one is running. */
  const retryPreparation = useCallback(
    async (id: string) => {
      try {
        await jobs.retryDerivation(projectId, id, AbortSignal.timeout(JOB_TIMEOUT_MS));
        setReadiness((previous) =>
          previous.selected?.id === id
            ? { ...previous, prepare: "working", unprepared: false }
            : previous,
        );
        return true;
      } catch {
        return false;
      } finally {
        refresh.current();
      }
    },
    [jobs, projectId],
  );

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
          silence: "waiting" as const,
          unprepared: false,
        }
      : readiness,
    refresh: useCallback(() => refresh.current(), []),
    retryPreparation,
  };
}
