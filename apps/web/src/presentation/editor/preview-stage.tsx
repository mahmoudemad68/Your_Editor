"use client";

import { localizeWorkspaceMessage, usePreferences } from "../i18n";
import { contentLanguage } from "../text/content-language";
import { useEditorCopy } from "./copy";
import { CompositionPreview } from "./composition-preview";

import {
  Clapperboard,
  Film,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { DemoEffect } from "../../contracts/demo-panels-port";
import type { TargetPlatform } from "../../contracts/platform-presets";
import type { CaptionStyle, EditorTimeline } from "../../editor-contract";
import type { MediaLibraryApi } from "../../media-library-contract";
import { Button, IconButton } from "../ui/button";
import { SegmentedControl } from "../ui/tabs";
import { type PreviewClock, usePreviewTime } from "./preview-clock";
import {
  snapToFrame,
  stepFrameIndex,
  timecode,
  type FrameRate,
  type TimelineClipData,
} from "./time";
import type { TimelineItem } from "./track-model";
import { safeZoneLabel } from "./panels/caption-model";
import { DemoCaptionOverlay, SafeZoneFrame } from "./panels/caption-preview";
import { DemoEffectOverlay } from "./panels/demo-preview";

export type PreviewView = "composition" | "source";

/** Timeline time [from, to) that a range preview plays. */
export interface PlaybackRange {
  from: bigint;
  to: bigint;
}

export interface PlaybackHandle {
  toggle(): void;
  stepFrames(frames: number): void;
  /**
   * Plays timeline time [from, to) of the selected clip once, and loads its source first when
   * needed. False when the source cannot be loaded; the stage then shows why.
   */
  playRange(from: bigint, to: bigint): Promise<boolean>;
  /** Stops a range preview, also while its source still loads. Other playback goes on. */
  stopRange(): void;
}

function TransportTime({
  clock,
  duration,
  rate,
}: {
  clock: PreviewClock;
  duration: bigint;
  rate: FrameRate;
}) {
  const copyText = useEditorCopy();
  const now = usePreviewTime(clock);
  return (
    // Visually hidden words name each value; aria-label on a plain span is not reliably read.
    // No live region: the time changes every frame while playing.
    <span className="timecode px-ui-8 text-sm" dir="ltr">
      <span className="sr-only">{copyText("Current time")} </span>
      <span data-current-time>{timecode(now, rate)}</span>
      <span aria-hidden="true"> / </span>
      <span className="sr-only">{copyText(", duration")} </span>
      <span data-duration>{timecode(duration, rate)}</span>
    </span>
  );
}

export function PreviewStage({
  mode,
  clock,
  rate,
  duration,
  width,
  height,
  clip,
  captions,
  captionsHidden,
  captionStyles,
  captionPlatform,
  highlightCaptions,
  effects,
  muted: laneMuted,
  projectId,
  media,
  saved,
  handle,
  onRangeChange,
}: {
  mode: "live" | "demo";
  clock: PreviewClock;
  rate: FrameRate;
  duration: bigint;
  width: number;
  height: number;
  clip: TimelineClipData | undefined;
  captions: readonly TimelineItem[];
  captionsHidden: boolean;
  captionStyles: ReadonlyMap<string, CaptionStyle>;
  captionPlatform?: TargetPlatform | undefined;
  highlightCaptions: boolean;
  effects?: Partial<Record<DemoEffect["kind"], DemoEffect>> | undefined;
  muted: boolean;
  projectId: string;
  media: MediaLibraryApi | null;
  /** The version the live composition shows: the newest saved one, even while a draft is kept. */
  saved: EditorTimeline;
  handle?: Ref<PlaybackHandle>;
  /** The range preview that plays or waits for its source, or null once it ended. Must be stable. */
  onRangeChange?: (range: PlaybackRange | null) => void;
}) {
  const copyText = useEditorCopy();
  const [view, setView] = useState<PreviewView>("composition");
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [guide, setGuide] = useState(true);
  const [volume, setVolume] = useState(80);
  const [muted, setMuted] = useState(false);
  const [source, setSource] = useState<{ url: string; clipId: string } | null>(null);
  const [sourceState, setSourceState] = useState<"idle" | "loading" | "unavailable" | "error">(
    "idle",
  );
  const { language } = usePreferences();
  const [sourceMessage, setSourceMessage] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  // The range preview, if any. Any other seek, step or play/pause ends it.
  const range = useRef<PlaybackRange | null>(null);
  const playWhenLoaded = useRef(false);
  const clipFrom = clip ? BigInt(clip.timelineStartUs) : 0n;
  const clipIn = clip ? BigInt(clip.inPoint) : 0n;
  const clipOut = clip ? BigInt(clip.outPoint) : 0n;
  const sourceLoaded = Boolean(source && clip && source.clipId === clip.id);
  const usingVideo = view === "source" && sourceLoaded;
  const composed = mode === "live" && view === "composition";
  const [composedReady, setComposedReady] = useState(false);
  const canPlay = duration > 0n && (mode === "demo" || usingVideo || (composed && composedReady));

  // The loaded source belongs to one clip; selecting another clip unloads it.
  useEffect(() => {
    if (source && clip?.id !== source.clipId) {
      stopRange();
      setSource(null);
      setSourceState("idle");
    }
  }, [clip?.id, source]);

  // Playback loop. Video time is source time; the playhead is timeline time.
  useEffect(() => {
    if (!playing || composed) return; // The Player keeps the time of the live composition.
    let handle = 0;
    let last = performance.now();
    const element = video.current;
    if (usingVideo && element) void element.play().catch(() => setPlaying(false));
    const tick = (now: number) => {
      if (usingVideo && element) {
        const sourceUs = BigInt(Math.round(element.currentTime * 1_000_000));
        const at = clipFrom + (sourceUs > clipIn ? sourceUs - clipIn : 0n);
        const stop = range.current?.to;
        if (stop !== undefined && at >= stop) {
          element.pause();
          clock.publish(stop);
          setPlaying(false);
          return;
        }
        if (sourceUs >= clipOut || element.ended) {
          if (loop && !range.current) {
            element.currentTime = Number(clipIn) / 1_000_000;
            clock.publish(clipFrom);
          } else {
            element.pause();
            clock.publish(snapToFrame(clipFrom + (clipOut - clipIn), rate));
            setPlaying(false);
            return;
          }
        } else clock.publish(at);
      } else {
        const elapsed = BigInt(Math.round((now - last) * 1000));
        let next = clock.get() + elapsed;
        if (next >= duration) {
          if (!loop) {
            clock.publish(duration);
            setPlaying(false);
            return;
          }
          next = 0n;
        }
        clock.publish(next);
      }
      last = now;
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(handle);
      element?.pause();
    };
  }, [playing, composed, usingVideo, loop, clock, clipFrom, clipIn, clipOut, duration, rate]);

  // Seeking the timeline moves the source video when the playhead is inside the loaded clip.
  useEffect(
    () =>
      clock.onSeek((at) => {
        const element = video.current;
        if (!usingVideo || !element) return;
        const inside = at >= clipFrom && at < clipFrom + (clipOut - clipIn);
        if (inside) element.currentTime = Number(clipIn + (at - clipFrom)) / 1_000_000;
      }),
    [clock, usingVideo, clipFrom, clipIn, clipOut],
  );

  useEffect(() => clock.onSeek(endRange), [clock]);

  // However playback stopped, the range is over, unless it still waits for its source.
  useEffect(() => {
    if (!playing && !playWhenLoaded.current) endRange();
  }, [playing]);
  useEffect(() => endRange, []);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.volume = volume / 100;
    element.muted = muted || laneMuted;
  }, [volume, muted, laneMuted, usingVideo]);

  function setRange(next: PlaybackRange | null) {
    range.current = next;
    onRangeChange?.(next);
  }

  function endRange() {
    playWhenLoaded.current = false;
    if (range.current) setRange(null);
  }

  function stopRange() {
    if (!range.current) return;
    endRange();
    setPlaying(false);
  }

  function stepFrames(frames: number) {
    setPlaying(false);
    clock.seek(stepFrameIndex(clock.get(), BigInt(frames), rate, duration));
  }

  function toggle() {
    if (!canPlay) return;
    endRange();
    if (!playing && clock.get() >= duration) clock.seek(0n);
    setPlaying((value) => !value);
  }

  async function playRange(from: bigint, to: bigint) {
    clock.seek(from);
    setRange({ from, to });
    if (usingVideo && video.current?.readyState) {
      setPlaying(true);
      return true;
    }
    // A range preview needs the sound of the source. The live composition is silent.
    setView("source");
    playWhenLoaded.current = true;
    if (sourceLoaded || sourceState === "loading") return true;
    if (await loadSource()) return true;
    endRange();
    return false;
  }

  useImperativeHandle(handle, () => ({ toggle, stepFrames, playRange, stopRange }));

  async function loadSource(): Promise<boolean> {
    if (!media || !clip?.sourceId) return false;
    setSourceState("loading");
    setSourceMessage(null);
    const result = await media.getMediaPreview(projectId, clip.sourceId);
    if (!result.ok) {
      setSourceState("error");
      setSourceMessage(localizeWorkspaceMessage(result.message, language));
      return false;
    }
    if (!result.data.proxy.available || !result.data.proxy.url) {
      setSourceState("unavailable");
      return false;
    }
    setSource({ url: result.data.proxy.url, clipId: clip.id });
    setSourceState("idle");
    return true;
  }

  const ratio = width > 0 && height > 0 ? `${width} / ${height}` : "16 / 9";
  const illustrative = mode === "demo" && view === "composition";
  const fps =
    rate.denominator === "1"
      ? `${rate.numerator} fps`
      : `${(Number(rate.numerator) / Number(rate.denominator)).toFixed(2)} fps`;

  return (
    <section
      aria-label={copyText("Preview")}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-sunken"
    >
      <div className="flex flex-wrap items-center gap-ui-8 border-b border-border-default px-ui-12 py-ui-4">
        <SegmentedControl
          label={copyText("Preview source")}
          value={view}
          onValueChange={(value) => {
            stopRange();
            setPlaying(false);
            setView(value as PreviewView);
          }}
          options={[
            {
              value: "composition",
              label:
                mode === "demo"
                  ? copyText("Composition preview (illustrative)")
                  : copyText("Composition preview"),
            },
            { value: "source", label: copyText("Source") },
          ]}
        />
        {mode === "live" ? (
          <span className="ui-caption text-text-secondary">
            {composed
              ? copyText("Shows the saved timeline, without sound.")
              : copyText(
                  "Live preview plays the source. Render the saved timeline to see the edited result.",
                )}
          </span>
        ) : null}
        <span className="ui-caption ms-auto text-text-secondary" dir="ltr">
          {width > 0 ? `${width}×${height} · ${fps}` : fps}
        </span>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={guide}
          onClick={() => setGuide((value) => !value)}
        >
          {guide ? copyText("Guide: on") : copyText("Guide: off")}
        </Button>
      </div>
      <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden p-ui-12">
        <div
          className="relative isolate max-h-full max-w-full overflow-hidden rounded-6 bg-black [container-type:inline-size]"
          style={{ aspectRatio: ratio, height: "100%" }}
        >
          {composed ? (
            <CompositionPreview
              saved={saved}
              projectId={projectId}
              media={media}
              clock={clock}
              playing={playing}
              loop={loop}
              captionsHidden={captionsHidden}
              onPlayingChange={setPlaying}
              onReadyChange={setComposedReady}
            />
          ) : usingVideo && source ? (
            <video
              ref={video}
              aria-label={copyText("Source preview")}
              className="h-full w-full object-contain"
              src={source.url}
              preload="metadata"
              playsInline
              onLoadedMetadata={(event) => {
                const at = clock.get();
                const inside = at >= clipFrom && at < clipFrom + (clipOut - clipIn);
                event.currentTarget.currentTime =
                  Number(inside ? clipIn + (at - clipFrom) : clipIn) / 1_000_000;
                if (playWhenLoaded.current) {
                  playWhenLoaded.current = false;
                  setPlaying(true);
                }
              }}
              onError={() => {
                endRange();
                setSource(null);
                setPlaying(false);
                setSourceState("error");
                setSourceMessage(copyText("The preview link expired or failed. Load it again."));
              }}
            />
          ) : illustrative ? (
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[linear-gradient(180deg,#5b6f8a_0%,#c9a27a_55%,#3b3328_100%)]"
            >
              <div className="absolute inset-x-0 bottom-[38%] h-[30%] bg-[linear-gradient(180deg,transparent,#2a241d)]" />
              <Clapperboard
                className="absolute top-[30%] left-1/2 -translate-x-1/2 text-white/50"
                size={40}
              />
            </div>
          ) : (
            <div className="absolute inset-0 grid place-items-center p-ui-16 text-center text-sm text-white/80">
              <div className="grid justify-items-center gap-ui-8">
                <Film aria-hidden="true" size={28} />
                {mode === "demo" ? (
                  <p>{copyText("The demo ships no source media. This is a sample placeholder.")}</p>
                ) : !clip ? (
                  <p>{copyText("Select a clip to preview its source.")}</p>
                ) : sourceState === "unavailable" ? (
                  <p>{copyText("No playable preview is available for this source yet.")}</p>
                ) : (
                  <>
                    {sourceState === "error" && sourceMessage ? (
                      <p
                        className="text-status-danger-text"
                        lang={contentLanguage(sourceMessage)}
                        dir="auto"
                      >
                        {sourceMessage}
                      </p>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={sourceState === "loading"}
                      disabled={!media}
                      onClick={() => void loadSource()}
                    >
                      {copyText("Load source preview")}
                    </Button>
                    {!media ? <p>{copyText("Source preview is not available here.")}</p> : null}
                  </>
                )}
              </div>
            </div>
          )}
          {illustrative && clip && effects ? (
            <DemoEffectOverlay clock={clock} clip={clip} effects={effects} />
          ) : null}
          {illustrative && !captionsHidden ? (
            <DemoCaptionOverlay
              clock={clock}
              items={captions}
              tracks={captionStyles}
              highlight={highlightCaptions}
            />
          ) : null}
          {guide && (illustrative || mode === "live") && captionPlatform ? (
            <SafeZoneFrame platform={captionPlatform} />
          ) : null}
          {guide && (illustrative || mode === "live") && !captionPlatform ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-[6%] top-[8%] bottom-[18%] rounded-4 border border-dashed border-white/70"
            >
              <span className="absolute end-ui-4 top-ui-4 rounded-4 bg-black/60 px-ui-4 text-[10px] text-white/90">
                {copyText("Guide")}
              </span>
            </div>
          ) : null}
          {/* D4 label: wraps instead of truncating, so the whole wording is always visible. The live
              composition is neither illustrative nor the source, so nothing covers its picture. */}
          {composed ? null : (
            <span
              data-preview-label
              dir="auto"
              className="absolute top-ui-8 start-ui-8 max-w-[calc(100%-var(--spacing-ui-16))] rounded-4 bg-black/70 px-ui-4 text-[11px] leading-tight text-balance break-words text-white"
            >
              {illustrative ? copyText("Illustrative — not a render") : copyText("Source")}
            </span>
          )}
        </div>
      </div>
      {guide && captionPlatform && (illustrative || mode === "live") ? (
        <p className="ui-caption px-ui-12 pb-ui-4 text-center text-text-secondary">
          <bdi dir="auto">{safeZoneLabel(captionPlatform, copyText, language)}</bdi>
        </p>
      ) : null}
      {/* Media transport keeps its left-to-right order in RTL, like the timeline's time axis. */}
      <div
        role="toolbar"
        aria-label={copyText("Playback controls")}
        dir="ltr"
        data-time-direction="ltr"
        className="mx-auto mb-ui-8 flex flex-wrap items-center justify-center gap-ui-4 rounded-8 border border-border-default bg-surface px-ui-8 py-ui-4"
      >
        <IconButton
          aria-label={copyText("Previous frame")}
          aria-keyshortcuts=","
          icon={<SkipBack size={16} />}
          disabled={duration === 0n}
          onClick={() => stepFrames(-1)}
        />
        <IconButton
          aria-label={playing ? copyText("Pause") : copyText("Play")}
          aria-keyshortcuts="Space"
          icon={playing ? <Pause size={16} /> : <Play size={16} />}
          disabled={!canPlay}
          title={
            canPlay
              ? undefined
              : composed
                ? copyText("The composition preview is not ready.")
                : copyText("Load the source preview to play it.")
          }
          onClick={toggle}
        />
        <IconButton
          aria-label={copyText("Next frame")}
          aria-keyshortcuts="."
          icon={<SkipForward size={16} />}
          disabled={duration === 0n}
          onClick={() => stepFrames(1)}
        />
        <IconButton
          aria-label={copyText("Loop")}
          aria-pressed={loop}
          icon={<Repeat size={16} />}
          onClick={() => setLoop((value) => !value)}
        />
        <TransportTime clock={clock} duration={duration} rate={rate} />
        <IconButton
          aria-label={muted ? copyText("Unmute") : copyText("Mute")}
          aria-pressed={muted}
          icon={muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          disabled={!usingVideo}
          title={usingVideo ? undefined : copyText("No audio in this preview.")}
          onClick={() => setMuted((value) => !value)}
        />
        <input
          type="range"
          aria-label={copyText("Volume")}
          min={0}
          max={100}
          value={volume}
          disabled={!usingVideo}
          className="w-20 accent-(--color-action-default)"
          onChange={(event) => setVolume(Number(event.target.value))}
        />
      </div>
    </section>
  );
}
