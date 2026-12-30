"use client";

import { useEffect, useState } from "react";
import type { FontApi, FontRecord } from "../../contracts/fonts-port";

/**
 * The font registry of the project, once a timeline chose a font that is not known yet. It says
 * which scripts each font supports, and with that which fallback fonts the composition needs.
 */
export function usePreviewFonts({
  projectId,
  chosen,
  api,
}: {
  projectId: string;
  chosen: readonly string[];
  api: FontApi;
}) {
  const [fonts, setFonts] = useState<readonly FontRecord[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const missing = chosen.filter((id) => !fonts.some((font) => font.id === id)).join(" ");
  useEffect(() => {
    setFailed(false);
    if (!missing) return;
    const request = new AbortController();
    void api.list(projectId, request.signal).then((result) => {
      if (request.signal.aborted) return;
      const known = new Set(result.ok ? result.data.map((font) => font.id) : []);
      if (result.ok && missing.split(" ").every((id) => known.has(id))) setFonts(result.data);
      else setFailed(true);
    });
    return () => request.abort();
  }, [api, projectId, missing, attempt]);
  return {
    /** Null while a chosen font is unknown. */
    fonts: missing ? null : fonts,
    failed,
    retry: () => setAttempt((value) => value + 1),
  };
}
