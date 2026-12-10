"use client";

import {
  AudioLines,
  Captions,
  FileText,
  Film,
  Music,
  PanelLeftClose,
  Sparkles,
  Type,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { AnalysisPort, TranscriptView } from "../../contracts/analysis-port";
import type { AssetKind, AssetsPort, AssetSummary } from "../../contracts/assets-port";
import type { EditorTimeline } from "../../editor-contract";
import type { LibraryItem, MediaLibraryApi } from "../../media-library-contract";
import { cn } from "../cn";
import { Badge } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { SearchField } from "../ui/fields";
import { timecode, type FrameRate, type TimelineClipData } from "./time";
import { captionItems } from "./track-model";

export type ResourceKind = "media" | "analysis" | "captions" | "effects" | "audio" | "graphics";

export const RESOURCES: { kind: ResourceKind; label: string; icon: typeof Film }[] = [
  { kind: "media", label: "Media", icon: Film },
  { kind: "analysis", label: "Analysis", icon: FileText },
  { kind: "captions", label: "Captions", icon: Captions },
  { kind: "effects", label: "Effects", icon: Sparkles },
  { kind: "audio", label: "Audio", icon: Music },
  { kind: "graphics", label: "Graphics", icon: Type },
];

/** Vertical tool rail. One tab stop; Up/Down/Home/End move between tools. */
export function ToolRail({
  active,
  open,
  onChoose,
}: {
  active: ResourceKind;
  open: boolean;
  onChoose: (kind: ResourceKind) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    let next = -1;
    if (event.key === "ArrowDown") next = (index + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    if (next < 0) return;
    event.preventDefault();
    buttons[next]?.focus();
  }
  return (
    <div
      role="toolbar"
      aria-label="Editing tools"
      aria-orientation="vertical"
      onKeyDown={onKeyDown}
      className="flex flex-col items-stretch gap-ui-4 border-e border-border-default bg-surface p-ui-4"
    >
      {RESOURCES.map(({ kind, label, icon: Icon }) => (
        <button
          key={kind}
          type="button"
          aria-pressed={open && active === kind}
          tabIndex={active === kind ? 0 : -1}
          onClick={() => onChoose(kind)}
          className="grid min-h-ui-44 w-ui-56 place-items-center gap-0.5 rounded-6 border border-transparent py-ui-4 text-[11px] text-text-secondary hover:bg-action-neutral-hover hover:text-text-primary aria-pressed:border-status-info-text aria-pressed:bg-status-info-surface aria-pressed:text-text-primary"
        >
          <Icon size={18} aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>
  );
}

function Unavailable({ title, message }: { title: string; message: string }) {
  return (
    <div className="grid gap-ui-4 rounded-8 border border-dashed border-border-strong p-ui-12">
      <p className="ui-label">{title}</p>
      <p className="ui-caption text-text-secondary">{message}</p>
    </div>
  );
}

function durationLabel(duration: string | null, rate: FrameRate) {
  return duration ? timecode(BigInt(duration), rate).slice(3, 8) : "—";
}

function MediaPanel({
  mode,
  media,
  projectId,
  currentSource,
  rate,
  onUseForTimeline,
  canCreate,
  items,
  setItems,
}: {
  mode: "live" | "demo";
  media: MediaLibraryApi | null;
  projectId: string;
  currentSource: string | null;
  rate: FrameRate;
  onUseForTimeline: ((id: string) => void) | null;
  canCreate: boolean;
  items: readonly LibraryItem[] | null;
  setItems: (items: readonly LibraryItem[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const requested = useRef(false);

  useEffect(() => {
    if (!media || requested.current || items) return;
    requested.current = true;
    const controller = new AbortController();
    setState("loading");
    void media.listMedia(projectId, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setItems(result.data);
        setState("idle");
      } else {
        setState("error");
        setMessage(result.message);
      }
    });
    return () => {
      controller.abort();
      requested.current = false;
    };
  }, [media, projectId, items, setItems]);

  const filtered = useMemo(
    () =>
      (items ?? []).filter((item) =>
        (item.displayFilename ?? "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      ),
    [items, query],
  );

  return (
    <div className="grid gap-ui-12">
      <SearchField
        label="Search media"
        placeholder="Search names"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="flex items-center justify-between gap-ui-8">
        <p className="ui-label text-text-secondary">All media</p>
        {mode === "live" ? (
          <Button asChild variant="secondary" size="sm">
            <a href={`/projects/${encodeURIComponent(projectId)}`}>
              <Upload size={14} aria-hidden="true" /> Upload
            </a>
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            icon={<Upload size={14} />}
            disabled
            title="Uploads are not part of the demo."
          >
            Upload
          </Button>
        )}
      </div>
      {!media ? (
        <Unavailable title="Media list" message="The media list is not available here." />
      ) : state === "loading" ? (
        <p className="ui-caption text-text-secondary" aria-busy="true">
          Loading media…
        </p>
      ) : state === "error" ? (
        <p className="ui-caption text-status-danger-text">{message}</p>
      ) : filtered.length === 0 ? (
        <p className="ui-caption text-text-secondary">
          {items?.length ? "No media matches this search." : "No media in this project yet."}
        </p>
      ) : (
        <ul className="grid gap-ui-8">
          {filtered.map((item) => {
            const current = item.id === currentSource;
            const usable = item.validationStatus === "validated" && item.kind === "video";
            return (
              <li
                key={item.id}
                className={cn(
                  "grid gap-ui-4 rounded-8 border p-ui-8",
                  current
                    ? "border-timeline-selection bg-timeline-selection-surface"
                    : "border-border-default bg-surface-raised",
                )}
              >
                <span className="ui-label flex items-center gap-ui-4">
                  {item.kind === "audio" ? (
                    <AudioLines size={14} aria-hidden="true" />
                  ) : (
                    <Film size={14} aria-hidden="true" />
                  )}
                  <bdi dir="auto" className="truncate">
                    {item.displayFilename ?? "Untitled media"}
                  </bdi>
                </span>
                <span className="ui-caption timecode text-text-secondary">
                  {durationLabel(item.duration, rate)} ·{" "}
                  {item.validationStatus === "rejected" ? "Rejected" : item.inspectionStatus}
                  {current ? " · In timeline" : ""}
                </span>
                {onUseForTimeline && usable ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canCreate}
                    onClick={() => onUseForTimeline(item.id)}
                  >
                    Use for new timeline
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function AnalysisPanel({
  analysis,
  projectId,
  clip,
  rate,
  onSeekSource,
}: {
  analysis: AnalysisPort | null;
  projectId: string;
  clip: TimelineClipData | undefined;
  rate: FrameRate;
  onSeekSource: (sourceUs: bigint) => void;
}) {
  const [transcript, setTranscript] = useState<TranscriptView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const sourceId = clip?.sourceId ?? null;
  useEffect(() => {
    if (!analysis || !sourceId) return;
    const controller = new AbortController();
    setTranscript(null);
    setMessage(null);
    void analysis
      .readOverview(projectId, sourceId, { signal: controller.signal })
      .then((outcome) => {
        if (controller.signal.aborted || outcome.kind === "cancelled") return;
        if (outcome.kind === "success") setTranscript(outcome.data.transcript);
        else setMessage(outcome.message);
      });
    return () => controller.abort();
  }, [analysis, projectId, sourceId]);
  if (!analysis) return <Unavailable title="Analysis" message="Analysis is not available here." />;
  if (!sourceId)
    return <p className="ui-caption text-text-secondary">Select a clip to see its analysis.</p>;
  if (message) return <p className="ui-caption text-status-danger-text">{message}</p>;
  if (!transcript)
    return (
      <p className="ui-caption text-text-secondary" aria-busy="true">
        Loading transcript…
      </p>
    );
  if (transcript.status === "pending")
    return <p className="ui-caption text-text-secondary">Speech analysis is still running.</p>;
  if (transcript.status === "failed")
    return <p className="ui-caption text-status-danger-text">{transcript.reason}</p>;
  if (transcript.status === "not_available")
    return <p className="ui-caption text-text-secondary">No transcript for this source.</p>;
  return (
    <div className="grid gap-ui-8">
      <p className="ui-caption text-text-secondary">
        Transcript ({transcript.language}). Select a line to move the playhead to it.
      </p>
      <ul className="grid gap-ui-4">
        {transcript.segments.map((segment) => (
          <li key={segment.id}>
            <button
              type="button"
              className="grid w-full gap-0.5 rounded-6 p-ui-8 text-start hover:bg-action-neutral-hover"
              onClick={() => onSeekSource(BigInt(segment.startUs))}
            >
              <span className="timecode ui-caption text-text-secondary" dir="ltr">
                {timecode(BigInt(segment.startUs), rate)}
              </span>
              <span dir="auto" className="text-sm">
                {segment.text}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CaptionsPanel({
  mode,
  stored,
  rate,
  onSeek,
}: {
  mode: "live" | "demo";
  stored: EditorTimeline | null;
  rate: FrameRate;
  onSeek: (timelineUs: bigint) => void;
}) {
  const cues = stored ? captionItems(stored) : [];
  return (
    <div className="grid gap-ui-8">
      <p className="ui-caption text-text-secondary">
        {mode === "live"
          ? "Caption text comes from source analysis and stays read-only. Change the style in the Inspector."
          : "Authored sample cues. Timing is read-only; a correction workflow is planned."}
      </p>
      {cues.length === 0 ? (
        <p className="ui-caption text-text-secondary">No captions on this timeline yet.</p>
      ) : (
        <ul aria-label="Caption cues" className="grid gap-ui-4">
          {cues.map((cue) => (
            <li key={cue.id}>
              <button
                type="button"
                className="grid w-full gap-0.5 rounded-6 border border-border-default p-ui-8 text-start hover:bg-action-neutral-hover"
                onClick={() => onSeek(cue.from)}
              >
                <span className="timecode ui-caption text-text-secondary" dir="ltr">
                  {timecode(cue.from, rate)} – {timecode(cue.to, rate)}
                </span>
                <span dir="auto" className="text-sm">
                  {cue.text}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssetsPanel({
  kind,
  assets,
  projectId,
}: {
  kind: "effects" | "audio" | "graphics";
  assets: AssetsPort | null;
  projectId: string;
}) {
  const [list, setList] = useState<readonly AssetSummary[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const wanted: AssetKind | null = kind === "audio" ? "audio" : kind === "graphics" ? "font" : null;
  const available = assets?.availability.list.available ?? false;
  useEffect(() => {
    if (!assets || !available || !wanted) return;
    const controller = new AbortController();
    setList(null);
    setMessage(null);
    void assets.list(projectId, wanted, { signal: controller.signal }).then((outcome) => {
      if (controller.signal.aborted || outcome.kind === "cancelled") return;
      if (outcome.kind === "success") setList(outcome.data);
      else setMessage(outcome.message);
    });
    return () => controller.abort();
  }, [assets, available, projectId, wanted]);
  const title =
    kind === "effects" ? "Effects" : kind === "audio" ? "Audio and music" : "Graphics and fonts";
  if (!assets || !available) {
    const reason =
      assets && !assets.availability.list.available ? assets.availability.list.message : null;
    return (
      <Unavailable
        title={`${title}: not available yet`}
        message={reason ?? "There is no API for this library in the live workspace yet."}
      />
    );
  }
  if (!wanted)
    return (
      <Unavailable
        title="Effects: planned"
        message="This sample has no effects library. Effects are a planned workflow."
      />
    );
  if (message) return <p className="ui-caption text-status-danger-text">{message}</p>;
  if (!list)
    return (
      <p className="ui-caption text-text-secondary" aria-busy="true">
        Loading…
      </p>
    );
  return (
    <div className="grid gap-ui-8">
      {list.length === 0 ? (
        <p className="ui-caption text-text-secondary">
          No {title.toLocaleLowerCase()} in this sample. This library is planned.
        </p>
      ) : (
        <ul className="grid gap-ui-8">
          {list.map((item) => (
            <li
              key={item.assetId}
              className="grid gap-ui-4 rounded-8 border border-border-default p-ui-8"
            >
              <span className="ui-label">{item.name}</span>
              <span className="flex flex-wrap items-center gap-ui-4">
                <Badge tone={item.eligibility === "approved" ? "success" : "warning"}>
                  {item.eligibility === "approved"
                    ? "Approved"
                    : item.eligibility === "rejected"
                      ? "Rejected"
                      : "Pending review"}
                </Badge>
                <span className="ui-caption text-text-secondary">{item.licence}</span>
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled
                title="No prepared result in this sample."
              >
                Add to timeline (unavailable)
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ResourcePanel({
  kind,
  mode,
  projectId,
  stored,
  clip,
  rate,
  media,
  analysis,
  assets,
  mediaItems,
  setMediaItems,
  onClose,
  onSeek,
  onSeekSource,
  onUseForTimeline,
  canCreate,
}: {
  kind: ResourceKind;
  mode: "live" | "demo";
  projectId: string;
  stored: EditorTimeline | null;
  clip: TimelineClipData | undefined;
  rate: FrameRate;
  media: MediaLibraryApi | null;
  analysis: AnalysisPort | null;
  assets: AssetsPort | null;
  mediaItems: readonly LibraryItem[] | null;
  setMediaItems: (items: readonly LibraryItem[]) => void;
  onClose: () => void;
  onSeek: (timelineUs: bigint) => void;
  onSeekSource: (sourceUs: bigint) => void;
  onUseForTimeline: ((id: string) => void) | null;
  canCreate: boolean;
}) {
  const label = RESOURCES.find((item) => item.kind === kind)?.label ?? "";
  const title = kind === "media" ? "Project media" : label;
  return (
    <section aria-label={`${label} panel`} className="flex min-h-0 flex-col bg-surface">
      <div className="flex items-center justify-between gap-ui-8 border-b border-border-default px-ui-12 py-ui-8">
        <h2 className="text-base font-semibold">{title}</h2>
        <IconButton
          aria-label={`Collapse ${label.toLocaleLowerCase()} panel`}
          size="sm"
          directional
          icon={<PanelLeftClose size={16} />}
          onClick={onClose}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-ui-12">
        {kind === "media" ? (
          <MediaPanel
            mode={mode}
            media={media}
            projectId={projectId}
            currentSource={clip?.sourceId ?? null}
            rate={rate}
            onUseForTimeline={onUseForTimeline}
            canCreate={canCreate}
            items={mediaItems}
            setItems={setMediaItems}
          />
        ) : kind === "analysis" ? (
          <AnalysisPanel
            analysis={analysis}
            projectId={projectId}
            clip={clip}
            rate={rate}
            onSeekSource={onSeekSource}
          />
        ) : kind === "captions" ? (
          <CaptionsPanel mode={mode} stored={stored} rate={rate} onSeek={onSeek} />
        ) : (
          <AssetsPanel kind={kind} assets={assets} projectId={projectId} />
        )}
      </div>
    </section>
  );
}
