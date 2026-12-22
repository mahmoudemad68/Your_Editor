"use client";

import { Film } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { TranscriptSegmentView } from "../../contracts/analysis-port";
import type { MediaPreview } from "../../media-library-contract";
import { useEditorCopy } from "../editor/copy";
import { FramePlayer } from "../player/frame-player";
import { createPlayerClock } from "../player/player-clock";
import { PROXY_FRAME_RATE } from "../player/proxy-rate";
import { Button } from "../ui/button";
import { useFocusRecovery } from "../ui/use-focus-recovery";
import { useWorkspace } from "../workspace/workspace-provider";
import { useMediaCopy } from "./copy";

function captionTime(microseconds: string) {
  const ms = BigInt(microseconds) / 1_000n;
  return (
    [ms / 3_600_000n, (ms / 60_000n) % 60n, (ms / 1_000n) % 60n]
      .map((value) => String(value).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1_000n).padStart(3, "0")
  );
}

export function SourcePreview({
  projectId,
  mediaId,
  enabled,
  transcript,
}: {
  projectId: string;
  mediaId: string;
  enabled: boolean;
  transcript:
    { readonly language: string; readonly segments: readonly TranscriptSegmentView[] } | undefined;
}) {
  const copyText = useMediaCopy();
  const playerCopy = useEditorCopy();
  const { media } = useWorkspace();
  // Outlives the video element, so a refreshed or reloaded link resumes at the same frame.
  const [clock] = useState(() => createPlayerClock());
  const [preview, setPreview] = useState<MediaPreview>();
  const [broken, setBroken] = useState(false);
  const [loading, setLoading] = useState(false);
  const [revision, refresh] = useState(0);
  const [captions, setCaptions] = useState<string>();
  const [captionsShown, setCaptionsShown] = useState(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const rememberFocus = useFocusRecovery(refreshButton);
  const refreshHadFocus = useRef(false);
  const segments = transcript?.segments;
  useEffect(() => {
    setCaptions(undefined);
    if (!segments?.length) return;
    const cues = segments.map((cue) => {
      const start = captionTime(cue.startUs);
      const end = captionTime(cue.endUs);
      const line = cue.text
        .replace(/[\r\n]+/g, " ")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return start < end ? `${start} --> ${end}\n${line}\n\n` : "";
    });
    const url = URL.createObjectURL(new Blob(["WEBVTT\n\n", ...cues], { type: "text/vtt" }));
    setCaptions(url);
    return () => URL.revokeObjectURL(url);
  }, [segments]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setLoading(true);
    void media
      .getMediaPreview(projectId, mediaId, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        // A failed link stays hidden until its replacement arrives.
        setPreview(result.ok ? result.data : undefined);
        setBroken(!result.ok);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBroken(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [enabled, media, mediaId, projectId, revision]);
  // The button is disabled while loading, which drops its focus to the page.
  useEffect(() => {
    if (loading || !refreshHadFocus.current) return;
    refreshHadFocus.current = false;
    if (document.activeElement === document.body) refreshButton.current?.focus();
  }, [loading]);
  function fail() {
    rememberFocus();
    setBroken(true);
  }
  const video = preview?.proxy.url;
  const poster = preview?.poster.url;
  return (
    <section className="grid gap-ui-8 rounded-8 border border-border-default bg-surface p-ui-16">
      <h2 className="font-semibold">{copyText("Source video")}</h2>
      {enabled && !broken && (video || poster) ? (
        video ? (
          <FramePlayer
            clock={clock}
            rate={PROXY_FRAME_RATE}
            src={video}
            poster={poster ?? undefined}
            label={copyText("Source video preview")}
            captions={
              captions
                ? {
                    src: captions,
                    label: copyText("Source captions"),
                    language: transcript?.language,
                    shown: captionsShown,
                    onShownChange: setCaptionsShown,
                  }
                : undefined
            }
            onError={fail}
          />
        ) : (
          // The poster URL is private and must go directly to object storage.
          <img
            className="aspect-video w-full rounded-6 bg-surface-sunken object-contain"
            alt={copyText("Source thumbnail")}
            src={poster!}
            onError={fail}
          />
        )
      ) : (
        <div className="grid aspect-video place-content-center justify-items-center gap-ui-8 rounded-6 bg-surface-sunken p-ui-12 text-center text-text-secondary">
          <Film aria-hidden="true" />
          {broken && !loading ? (
            <p role="alert" className="ui-body">
              {playerCopy("The preview link expired or failed. Load it again.")}
            </p>
          ) : (
            <p role="status" className="ui-body">
              {loading
                ? copyText("Loading source preview…")
                : copyText("Source preview unavailable.")}
            </p>
          )}
        </div>
      )}
      {enabled && (
        <Button
          ref={refreshButton}
          className="w-fit"
          size="md"
          loading={loading}
          onClick={(event) => {
            refreshHadFocus.current = document.activeElement === event.currentTarget;
            refresh((value) => value + 1);
          }}
        >
          {copyText("Refresh source preview")}
        </Button>
      )}
    </section>
  );
}
