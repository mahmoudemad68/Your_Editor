"use client";

import { useEffect, useState } from "react";
import type { CapabilityOutcome } from "../../contracts/capability-outcome";

/** Loads one outcome, keeps the previous one while reloading, and drops superseded responses. */
export function useRunRequest<T>(
  load: (signal: AbortSignal) => Promise<CapabilityOutcome<T>>,
  subscribe?: (listener: () => void) => () => void,
  beforeRefresh?: () => void,
) {
  const [outcome, setOutcome] = useState<CapabilityOutcome<T>>();
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  useEffect(() => {
    let request: AbortController | undefined;
    function refresh() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void load(controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          beforeRefresh?.();
          setOutcome(result);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          beforeRefresh?.();
          setOutcome({ kind: "error", message: "", retryable: true });
        });
    }
    refresh();
    const unsubscribe = subscribe?.(refresh);
    return () => {
      request?.abort();
      unsubscribe?.();
    };
  }, [beforeRefresh, load, revision, subscribe]);
  return { outcome, reload };
}
