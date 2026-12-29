"use client";

import { Film } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ExportReceipt } from "../export/export-receipt";
import { useMessages } from "../i18n";
import { Banner } from "../ui/banner";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/choices";
import { useWorkspace } from "../workspace/workspace-provider";
import type { ResultView } from "./live-run-copy";

/** Rendered output of a completed run beside its source video, with the authorized download. */
export function RunResult({
  projectId,
  renderJobId,
  timelineId,
}: {
  projectId: string;
  renderJobId: string | null;
  timelineId: string | null;
}) {
  const { exports } = useWorkspace();
  const t = useMessages();
  const copy = t.liveRuns;
  const [view, setView] = useState<ResultView>("both");
  const panels = useRef<HTMLDivElement>(null);

  // A hidden player keeps its position but must not keep playing sound.
  useEffect(() => {
    panels.current
      ?.querySelectorAll<HTMLVideoElement>("[hidden] video")
      .forEach((video) => video.pause());
  }, [view]);

  if (!renderJobId) return <Banner title={copy.noResult} />;
  return (
    <section
      aria-labelledby="run-result"
      className="grid min-w-0 gap-ui-16 rounded-8 border border-border-default bg-surface p-ui-16"
    >
      <h3 id="run-result" className="font-semibold">
        {copy.result}
      </h3>
      {timelineId && (
        <RadioGroup label={copy.view} className="flex flex-wrap gap-ui-8">
          {(Object.keys(copy.views) as ResultView[]).map((option) => (
            <Radio
              key={option}
              label={copy.views[option]}
              value={option}
              checked={view === option}
              onChange={() => setView(option)}
            />
          ))}
        </RadioGroup>
      )}
      <div
        ref={panels}
        className={`grid min-w-0 items-start gap-ui-16 ${view === "both" ? "md:grid-cols-2" : ""}`}
      >
        {timelineId && (
          <div hidden={view === "edited"} className="min-w-0">
            <OriginalVideo projectId={projectId} timelineId={timelineId} />
          </div>
        )}
        <div hidden={view === "original"} className="min-w-0">
          <h4 className="ui-label mb-ui-8">{copy.edited}</h4>
          <ExportReceipt
            projectId={projectId}
            jobId={renderJobId}
            mode="live"
            exports={exports}
            locale={t.language}
            autoOpen
          />
        </div>
      </div>
    </section>
  );
}

/** Signed preview of the timeline's first source video. */
function OriginalVideo({ projectId, timelineId }: { projectId: string; timelineId: string }) {
  const { editor, media } = useWorkspace();
  const copy = useMessages().liveRuns;
  const [source, setSource] = useState<
    { status: "loading" | "unavailable" } | { status: "ready"; url: string; poster: string | null }
  >({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setSource({ status: "loading" });
    void (async () => {
      const saved = await editor.read(projectId, timelineId, signal);
      const mediaId = saved.ok
        ? saved.data.timeline.tracks
            .flatMap((track) => track.clips)
            .find((clip) => clip.sourceId !== null)?.sourceId
        : undefined;
      const preview = mediaId ? await media.getMediaPreview(projectId, mediaId, { signal }) : null;
      if (signal.aborted) return;
      const url = preview?.ok ? preview.data.proxy.url : null;
      setSource(
        url && preview?.ok
          ? { status: "ready", url, poster: preview.data.poster.url }
          : { status: "unavailable" },
      );
    })().catch(() => {
      if (!signal.aborted) setSource({ status: "unavailable" });
    });
    return () => controller.abort();
  }, [attempt, editor, media, projectId, timelineId]);

  return (
    <div className="grid min-w-0 gap-ui-8">
      <h4 className="ui-label">{copy.original}</h4>
      {source.status === "ready" ? (
        <video
          aria-label={copy.original}
          className="max-h-80 w-full rounded-8 bg-black"
          controls
          playsInline
          preload="metadata"
          src={source.url}
          poster={source.poster ?? undefined}
          onError={() => setSource({ status: "unavailable" })}
        />
      ) : (
        <div className="grid min-h-40 place-content-center justify-items-center gap-ui-8 rounded-8 bg-surface-sunken p-ui-12 text-center text-text-secondary">
          <Film aria-hidden="true" size={20} strokeWidth={1.5} />
          <p role="status" className="ui-body">
            {source.status === "loading" ? copy.originalLoading : copy.originalUnavailable}
          </p>
          {source.status === "unavailable" && (
            <Button size="md" onClick={() => setAttempt((value) => value + 1)}>
              {copy.reloadOriginal}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
