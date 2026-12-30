"use client";

import { useEffect, useRef } from "react";
import type { EditorApi, EditorTimeline } from "../../editor-contract";

/** With the read itself this keeps a new version on screen within the 2 seconds of US-418. */
export const SAVED_VERSION_INTERVAL_MS = 1000;
const MAX_INTERVAL_MS = 30_000;
const TIMEOUT_MS = 10_000;

/**
 * Reads the saved timeline while the page is visible, because no event reports its changes. A
 * failed read changes nothing on screen and doubles the wait, up to 30 seconds.
 */
export function useSavedVersion({
  enabled,
  api,
  projectId,
  timelineId,
  base,
  onVersion,
}: {
  enabled: boolean;
  api: EditorApi;
  projectId: string;
  timelineId: string | undefined;
  /** The version on screen, or null while it is changing. A read that spans a change is dropped. */
  base: () => EditorTimeline | null;
  onVersion: (saved: EditorTimeline) => void;
}) {
  const latest = useRef({ base, onVersion });
  latest.current = { base, onVersion };
  useEffect(() => {
    if (!enabled || !timelineId) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let failures = 0;
    const schedule = () => {
      clearTimeout(timer);
      if (stop.signal.aborted || document.visibilityState !== "visible") return;
      timer = setTimeout(
        () => void check(),
        Math.min(MAX_INTERVAL_MS, SAVED_VERSION_INTERVAL_MS * 2 ** failures),
      );
    };
    const check = async () => {
      if (reading) return;
      clearTimeout(timer);
      const before = latest.current.base();
      if (before) {
        reading = true;
        const result = await api
          .read(
            projectId,
            timelineId,
            AbortSignal.any([stop.signal, AbortSignal.timeout(TIMEOUT_MS)]),
          )
          .catch(() => null);
        reading = false;
        if (stop.signal.aborted) return;
        failures = result?.ok ? 0 : Math.min(failures + 1, 5);
        if (result?.ok && latest.current.base() === before) latest.current.onVersion(result.data);
      }
      schedule();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void check();
      else clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule();
    return () => {
      stop.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, api, projectId, timelineId]);
}
