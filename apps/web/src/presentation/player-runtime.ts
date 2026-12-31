"use client";

import type * as Mapping from "@editagent/composition";
import type * as Composition from "@editagent/composition/react";
import type * as RemotionPlayer from "@remotion/player";
import { useEffect, useState } from "react";

export type PlayerRuntime = Pick<typeof RemotionPlayer, "Player"> &
  Pick<typeof Composition, "MediaSourceProvider" | "TimelineComposition"> &
  typeof Mapping;
/** A canonical timeline, as the mapping of the composition takes it. */
export type TimelineSnapshot = Parameters<typeof Mapping.previewCompositionProps>[0];

/** Remotion, the composition and the domain mapping stay out of the page's own bundle. */
async function loadPlayer(): Promise<PlayerRuntime> {
  const [{ Player }, { MediaSourceProvider, TimelineComposition }, mapping] = await Promise.all([
    import("@remotion/player"),
    import("@editagent/composition/react"),
    import("@editagent/composition"),
  ]);
  return { Player, MediaSourceProvider, TimelineComposition, ...mapping };
}

export function usePlayerRuntime(): {
  runtime: PlayerRuntime | null;
  failed: boolean;
  retry: () => void;
} {
  const [runtime, setRuntime] = useState<PlayerRuntime | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    loadPlayer().then(
      (loaded) => alive && setRuntime(loaded),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [attempt]);
  return {
    runtime,
    failed,
    retry: () => {
      setFailed(false);
      setAttempt((value) => value + 1);
    },
  };
}
