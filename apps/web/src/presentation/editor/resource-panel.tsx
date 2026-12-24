"use client";

import { contentLanguage } from "../text/content-language";
import { useMediaCopy } from "../media/copy";
import { localizeCapabilityMessage } from "./capability-copy";
import { useEditorCopy } from "./copy";

import {
  AudioLines,
  AudioWaveform,
  Captions,
  FileText,
  Film,
  Music,
  PanelLeftClose,
  Sparkles,
  Shapes,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AnalysisPort, TranscriptView } from "../../contracts/analysis-port";
import type { LibraryItem, MediaLibraryApi } from "../../media-library-contract";
import { cn } from "../cn";
import { localizeWorkspaceMessage, useMessages } from "../i18n";
import Link from "../locale-link";
import { displayTextOr } from "../text/display-text";
import { Button, IconButton } from "../ui/button";
import { SearchField } from "../ui/fields";
import { useOptionalWorkspace } from "../workspace/workspace-provider";
import { timecode, type FrameRate, type TimelineClipData } from "./time";

export type ResourceKind =
  "media" | "analysis" | "silences" | "captions" | "effects" | "audio" | "graphics";

export const RESOURCES: { kind: ResourceKind; label: string; icon: typeof Film }[] = [
  { kind: "media", label: "Media", icon: Film },
  { kind: "analysis", label: "Analysis", icon: FileText },
  { kind: "silences", label: "Silences", icon: AudioWaveform },
  { kind: "captions", label: "Captions", icon: Captions },
  { kind: "effects", label: "Effects", icon: Sparkles },
  { kind: "audio", label: "Audio", icon: Music },
  { kind: "graphics", label: "Assets", icon: Shapes },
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
  const copyText = useEditorCopy();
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
      data-editor-tools
      aria-label={copyText("Editing tools")}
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
          {copyText(label)}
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
  const copyText = useEditorCopy();
  const t = useMessages();
  const [query, setQuery] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const demoMedia = useOptionalWorkspace()?.demoMedia;
  const needsLoad = Boolean(demoMedia || !items);

  useEffect(() => {
    if (!media || !needsLoad) return;
    let request: AbortController | undefined;
    const load = () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setState("loading");
      void media.listMedia(projectId, { signal: controller.signal }).then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) {
          setItems(result.data);
          setState("idle");
        } else {
          setState("error");
          setMessage(localizeWorkspaceMessage(result.message, t.language));
        }
      });
    };
    load();
    const stop = demoMedia?.subscribe(load);
    return () => {
      stop?.();
      request?.abort();
    };
  }, [demoMedia, media, projectId, needsLoad, setItems, t.language]);

  const filtered = useMemo(
    () =>
      (items ?? []).filter((item) =>
        (item.displayFilename ?? "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      ),
    [items, query],
  );
  const emptyDemo = mode === "demo" && items?.length === 0;

  return (
    <div className="grid gap-ui-12">
      <SearchField
        label={copyText("Search media")}
        placeholder={copyText("Search names")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="flex items-center justify-between gap-ui-8">
        <p className="ui-label text-text-secondary">{copyText("All media")}</p>
        {mode === "live" ? (
          <Button asChild variant="secondary" size="sm">
            <a href={`/projects/${encodeURIComponent(projectId)}`}>
              <Upload size={14} aria-hidden="true" />
              {" " + copyText("Upload") + " "}
            </a>
          </Button>
        ) : emptyDemo ? null : (
          <Button
            variant="secondary"
            size="sm"
            icon={<Upload size={14} />}
            disabled
            title={copyText("Uploads are not part of the demo.")}
          >
            {copyText("Upload")}
          </Button>
        )}
      </div>
      {!media ? (
        <Unavailable
          title={copyText("Media list")}
          message={copyText("The media list is not available here.")}
        />
      ) : state === "loading" ? (
        <p className="ui-caption text-text-secondary" aria-busy="true">
          {copyText("Loading media…")}
        </p>
      ) : state === "error" ? (
        <p
          className="ui-caption text-status-danger-text"
          dir="auto"
          lang={contentLanguage(copyText(message ?? ""))}
        >
          {message ? copyText(message) : null}
        </p>
      ) : emptyDemo ? (
        <div className="grid justify-items-start gap-ui-8">
          <p className="ui-caption text-text-secondary">{t.demo.emptyEditorMedia}</p>
          <Button asChild variant="secondary" size="sm">
            <Link href={`/demo/projects/${encodeURIComponent(projectId)}/media`}>
              {t.demo.openMediaLibrary}
            </Link>
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        <p className="ui-caption text-text-secondary">
          {items?.length
            ? copyText("No media matches this search.")
            : copyText("No media in this project yet.")}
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
                  <bdi
                    dir="auto"
                    lang={contentLanguage(item.displayFilename ?? "")}
                    className="truncate"
                  >
                    {displayTextOr(item.displayFilename ?? "", copyText("Untitled media"))}
                  </bdi>
                </span>
                <span className="ui-caption timecode text-text-secondary">
                  {durationLabel(item.duration, rate)} ·{" "}
                  {item.validationStatus === "rejected"
                    ? copyText("Rejected")
                    : copyText(item.inspectionStatus)}
                  {current ? ` ${copyText("· In timeline")}` : ""}
                </span>
                {onUseForTimeline && usable ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canCreate}
                    onClick={() => onUseForTimeline(item.id)}
                  >
                    {copyText("Use for new timeline")}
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
  const copyText = useEditorCopy();
  const mediaCopy = useMediaCopy();
  const { language } = useMessages();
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
        else
          setMessage(
            localizeCapabilityMessage(
              outcome.message,
              language,
              mediaCopy("Analysis is not available."),
              outcome.kind === "unavailable" ? outcome.parameters : undefined,
            ),
          );
      });
    return () => controller.abort();
  }, [analysis, projectId, sourceId, language, mediaCopy]);
  if (!analysis)
    return (
      <Unavailable
        title={copyText("Analysis")}
        message={copyText("Analysis is not available here.")}
      />
    );
  if (!sourceId)
    return (
      <p className="ui-caption text-text-secondary">
        {copyText("Select a clip to see its analysis.")}
      </p>
    );
  if (message)
    return (
      <p
        className="ui-caption text-status-danger-text"
        dir="auto"
        lang={contentLanguage(copyText(message ?? ""))}
      >
        {message ? copyText(message) : null}
      </p>
    );
  if (!transcript)
    return (
      <p className="ui-caption text-text-secondary" aria-busy="true">
        {copyText("Loading transcript…")}
      </p>
    );
  if (transcript.status === "pending")
    return (
      <p className="ui-caption text-text-secondary">
        {copyText("Speech analysis is still running.")}
      </p>
    );
  if (transcript.status === "failed")
    return (
      <p
        className="ui-caption text-status-danger-text"
        dir="auto"
        lang={contentLanguage(copyText(transcript.reason))}
      >
        {copyText(transcript.reason)}
      </p>
    );
  if (transcript.status === "not_available")
    return (
      <p className="ui-caption text-text-secondary">{copyText("No transcript for this source.")}</p>
    );
  return (
    <div className="grid gap-ui-8">
      <p className="ui-caption text-text-secondary">
        {copyText("Transcript ({language}). Select a line to move the playhead to it.", {
          language: transcript.language,
        })}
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
              <span dir="auto" lang={contentLanguage(segment.text)} className="text-sm">
                {segment.text}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ResourcePanel({
  kind,
  mode,
  projectId,
  clip,
  rate,
  media,
  analysis,
  body,
  mediaItems,
  setMediaItems,
  onClose,
  onSeekSource,
  onUseForTimeline,
  canCreate,
}: {
  kind: ResourceKind;
  mode: "live" | "demo";
  projectId: string;
  clip: TimelineClipData | undefined;
  rate: FrameRate;
  media: MediaLibraryApi | null;
  analysis: AnalysisPort | null;
  body: ReactNode;
  mediaItems: readonly LibraryItem[] | null;
  setMediaItems: (items: readonly LibraryItem[]) => void;
  onClose: () => void;
  onSeekSource: (sourceUs: bigint) => void;
  onUseForTimeline: ((id: string) => void) | null;
  canCreate: boolean;
}) {
  const copyText = useEditorCopy();
  const label = RESOURCES.find((item) => item.kind === kind)?.label ?? "";
  const title = kind === "media" ? copyText("Project media") : copyText(label);
  return (
    <section
      aria-label={copyText("{tool} panel", { tool: copyText(label) })}
      className="flex min-h-0 flex-1 flex-col bg-surface"
    >
      <div className="flex items-center justify-between gap-ui-8 border-b border-border-default px-ui-12 py-ui-8">
        <h2 className="text-base font-semibold">{title}</h2>
        <IconButton
          aria-label={copyText("Collapse {tool} panel", {
            tool: copyText(label).toLocaleLowerCase(),
          })}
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
        ) : (
          body
        )}
      </div>
    </section>
  );
}
