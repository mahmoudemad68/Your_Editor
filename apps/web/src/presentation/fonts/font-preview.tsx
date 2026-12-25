"use client";

import { RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FontApi, FontRecord } from "../../contracts/fonts-port";
import { Button } from "../ui/button";
import { useFontCopy } from "./copy";

/** Basic letters only: the registry checks those, so no letter comes from another font. */
const LATIN_SAMPLE = "The quick brown fox jumps over the lazy dog";
const ARABIC_SAMPLE = "الخط الجميل يجعل الفيديو أوضح";

/** One weight and style that the file really has, so that the browser never imitates one. */
function face(font: FontRecord) {
  const { weights } = font;
  return {
    family: `font-preview-${font.sha256}`,
    weight: weights.includes(400) ? 400 : (weights[0] ?? 400),
    range: font.variable ? `${weights[0]} ${weights.at(-1)}` : String(weights[0]),
    style: font.variable ? "normal" : (font.styles[0] ?? "normal"),
  };
}

/**
 * Shows sample text in the stored font file itself. The file loads from a short-lived signed URL
 * when the preview comes near the screen. Until then, and after a failure, no sample is shown:
 * text in another font would look like a preview.
 */
export function FontPreview({
  projectId,
  font,
  name,
  api,
}: {
  projectId: string;
  font: FontRecord;
  name: string;
  api: FontApi;
}) {
  const copy = useFontCopy();
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const { family, weight, range, style } = face(font);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "200px" },
    );
    if (box.current) observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    const request = new AbortController();
    let loaded: FontFace | undefined;
    setState("loading");
    void (async () => {
      try {
        const file = await api.file(projectId, font.id, request.signal);
        if (request.signal.aborted) return;
        if (!file.ok) throw new Error(file.code);
        // JSON quoting is also valid CSS quoting for a normalized URL.
        const source = `url(${JSON.stringify(new URL(file.data.url).href)})`;
        const next = await new FontFace(family, source, { weight: range, style }).load();
        if (request.signal.aborted) return;
        loaded = next;
        document.fonts.add(next);
        setState("ready");
      } catch {
        if (!request.signal.aborted) setState("failed");
      }
    })();
    return () => {
      request.abort();
      if (loaded) document.fonts.delete(loaded);
    };
  }, [api, projectId, font.id, family, range, style, near, attempt]);

  const sample = {
    fontFamily: `"${family}"`,
    fontWeight: weight,
    fontStyle: style,
    fontSynthesis: "none",
  };
  return (
    <div
      ref={box}
      aria-busy={state === "loading"}
      className="grid min-h-[116px] min-w-0 content-center gap-ui-8 rounded-8 bg-surface-sunken p-ui-12"
    >
      {state === "ready" ? (
        <>
          {font.scripts.includes("Latn") ? (
            <p
              lang="en"
              dir="ltr"
              style={sample}
              className="overflow-anywhere text-start text-[22px] leading-[32px]"
            >
              {LATIN_SAMPLE}
            </p>
          ) : (
            <p className="ui-caption text-text-secondary">{copy.noLatin}</p>
          )}
          {font.supportsArabic ? (
            <p
              lang="ar"
              dir="rtl"
              style={sample}
              className="overflow-anywhere text-start text-[22px] leading-[40px]"
            >
              {ARABIC_SAMPLE}
            </p>
          ) : (
            <p className="ui-caption text-text-secondary">{copy.noArabic}</p>
          )}
        </>
      ) : state === "loading" ? (
        <p className="ui-caption text-text-secondary">{copy.previewLoading}</p>
      ) : (
        <div className="grid justify-items-start gap-ui-8">
          <p className="ui-caption text-status-danger-text">{copy.previewFailed}</p>
          <Button
            size="sm"
            icon={<RotateCw size={14} strokeWidth={1.5} />}
            onClick={() => {
              setAttempt((value) => value + 1);
            }}
          >
            {copy.retryPreview(name)}
          </Button>
        </div>
      )}
    </div>
  );
}
