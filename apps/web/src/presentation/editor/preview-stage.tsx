"use client";

import { localizeWorkspaceMessage, usePreferences } from "../i18n";
import { contentLanguage } from "../text/content-language";
import { useEditorCopy, type EditorCopyKey } from "./copy";
import { CompositionPreview } from "./composition-preview";
import {
  auditionRange,
  playSourceRange,
  type AuditionCut,
  type AuditionRange,
  type AuditionStatus,
  type CutAudition,
} from "./cut-audition";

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
import { MAX_SPEECH_US, type SpeechSlice } from "../../speech-slice";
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

/** Why a cut makes no sound yet, or cannot. */
const AUDITION_TEXT: Partial<Record<AuditionStatus, EditorCopyKey>> = {
  loading: "Loading the source speech…",
  blocked: "The browser blocked the sound. Use Retry on the cut to hear it.",
  unavailable:
    "The source speech of this video is not available, so this cut cannot be heard here.",
  unverified:
    "The timing of this video's preview is not checked yet, so its cuts cannot be heard here.",
  "no-frames":
    "This browser does not report when it shows a picture, so this cut cannot be heard here. Use an up-to-date browser, then Retry.",
  uncovered: "The picture of this video does not cover this whole cut, so it cannot be heard here.",
  "too-long": "This cut is longer than 5 minutes, so it cannot be heard here.",
  unsupported: "This cut does not match one part of its source, so it cannot be heard here.",
};
/** Fetch a new signed link at four fifths of its lifetime, before the storage refuses the old one. */
const RENEW_AT = 0.8;

interface LoadedSource {
  url: string;
  clipId: string;
  /**
   * Asked for a cut only. Whether the source can be heard next to this proxy, and the source time
   * of the picture. The sound itself is fetched for each cut.
   */
  speech: { picture: { originUs: bigint; endUs: bigint } | null; renewAtMs: number } | null;
}
/** A cut whose sound is here. */
interface Cue extends AuditionRange {
  readonly cutId: string;
  readonly originUs: bigint;
  readonly speech: SpeechSlice;
}

export interface PlaybackHandle {
  toggle(): void;
  stepFrames(frames: number): void;
  /**
   * Plays one proposed cut of the selected clip once, with the speech of its source, and loads
   * both first when needed. Call it from the user's action; `onAuditionChange` tells the rest.
   */
  playCut(cut: AuditionCut): void;
  /** Stops a cut, also while it still loads. Other playback goes on. */
  stopCut(): void;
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
  onAuditionChange,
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
  /** The cut that plays, loads or could not be played, or null once it ended. Must be stable. */
  onAuditionChange?: (audition: CutAudition | null) => void;
}) {
  const copyText = useEditorCopy();
  const [view, setView] = useState<PreviewView>("composition");
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [guide, setGuide] = useState(true);
  const [volume, setVolume] = useState(80);
  const [muted, setMuted] = useState(false);
  const [source, setSource] = useState<LoadedSource | null>(null);
  const [sourceState, setSourceState] = useState<"idle" | "loading" | "unavailable" | "error">(
    "idle",
  );
  const { language } = usePreferences();
  const [sourceMessage, setSourceMessage] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const sound = useRef<HTMLAudioElement>(null);
  // The cut on review, if any. Any other seek, step or play/pause ends it.
  const [audition, setAudition] = useState<CutAudition | null>(null);
  const reviewed = useRef<CutAudition | null>(null);
  /** Set once the sound of the cut is loaded. A new object plays again. */
  const [cue, setCue] = useState<Cue | null>(null);
  const cuePlayback = useRef<ReturnType<typeof playSourceRange> | null>(null);
  const request = useRef<AbortController | null>(null);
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
      setSource(null);
      setSourceState("idle");
    }
  }, [clip?.id, source]);
  // A cut belongs to the selected clip and to this stage.
  useEffect(() => stopCut, [clip?.id]);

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
        if (sourceUs >= clipOut || element.ended) {
          if (loop) {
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

  useEffect(() => clock.onSeek(stopCut), [clock]);
  // A page that nobody sees draws no picture and runs its timers late. A cut ends there, also while
  // it loads, and plays again only when it is asked for.
  useEffect(() => {
    const leave = () => {
      const status = reviewed.current?.status;
      if (status === "loading" || status === "playing" || status === "blocked") stopCut();
    };
    const hide = () => {
      if (document.visibilityState === "hidden") leave();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
    };
  }, []);

  useEffect(() => {
    if (video.current) {
      video.current.volume = volume / 100;
      // During a cut only its separate sound may be heard.
      video.current.muted = muted || laneMuted || cue !== null;
    }
    if (sound.current) {
      // A muted lane belongs to the edit. This is the source before any edit.
      sound.current.volume = volume / 100;
      sound.current.muted = muted;
    }
  }, [volume, muted, laneMuted, usingVideo, source, cue]);

  useEffect(() => {
    const audio = sound.current;
    if (!cue || !video.current || !audio) return;
    const url = URL.createObjectURL(cue.speech.wav);
    audio.src = url;
    const current = playSourceRange({
      picture: video.current,
      sound: audio,
      ...cue,
      onTime: (sourceUs) => clock.glide(cue.timelineFromUs + (sourceUs - cue.fromUs)),
      onStatus(status) {
        if (status === "ended") return stopCut();
        if (status === "no-frames") setCue(null);
        if (status === "failed") {
          // The links may be the reason, so Retry asks for new ones.
          setCue(null);
          setSource(null);
          setSourceState("error");
          setSourceMessage(copyText("The preview link expired or failed. Load it again."));
        }
        review({ cutId: cue.cutId, status });
      },
    });
    cuePlayback.current = current;
    return () => {
      current.stop();
      clock.settle();
      if (cuePlayback.current === current) cuePlayback.current = null;
      // Also drops what the element has decoded.
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [cue]);

  function review(next: CutAudition | null) {
    reviewed.current = next;
    setAudition(next);
    onAuditionChange?.(next);
  }

  function stopCut() {
    if (!reviewed.current) return;
    if (reviewed.current.status === "loading") {
      request.current?.abort();
      setSourceState((state) => (state === "loading" ? "idle" : state));
    }
    // Now, not after the next render: no sound may outlive the action that stopped it.
    cuePlayback.current?.stop();
    cuePlayback.current = null;
    setCue(null);
    review(null);
  }

  function stepFrames(frames: number) {
    setPlaying(false);
    clock.seek(stepFrameIndex(clock.get(), BigInt(frames), rate, duration));
  }

  function toggle() {
    if (reviewed.current?.status === "playing") return stopCut();
    if (reviewed.current?.status === "blocked" && cuePlayback.current?.resume()) return;
    if (!canPlay) return;
    stopCut();
    if (!playing && clock.get() >= duration) clock.seek(0n);
    setPlaying((value) => !value);
  }

  function playCut(cut: AuditionCut) {
    const { current } = reviewed;
    if (current?.cutId === cut.id && current.status === "blocked" && cuePlayback.current?.resume())
      return;
    stopCut();
    const range = clip && auditionRange(clip, cut);
    if (!range) return review({ cutId: cut.id, status: "unsupported" });
    setPlaying(false);
    clock.seek(range.timelineFromUs);
    // The live composition is silent, and it shows the edit instead of the source.
    setView("source");
    review({ cutId: cut.id, status: "loading" });
    void loadCut(range).then((result) => {
      if (typeof result !== "string") setCue({ ...range, ...result, cutId: cut.id });
      else if (result !== "cancelled") review({ cutId: cut.id, status: result });
    });
  }

  /** The proof and the sound of one cut, or why it cannot be played. */
  async function loadCut(
    range: AuditionRange,
  ): Promise<Pick<Cue, "originUs" | "speech"> | AuditionStatus | "cancelled"> {
    if (range.toUs - range.fromUs > MAX_SPEECH_US) return "too-long";
    let timing = sourceLoaded ? source?.speech : null;
    // A missing proof is asked for again, because a new inspection can bring it.
    if (!timing?.picture || Date.now() >= timing.renewAtMs) {
      const loaded = await loadSource(true);
      if (typeof loaded === "string") return loaded;
      timing = loaded.speech;
    }
    if (!timing) return "unavailable";
    const { picture } = timing;
    if (!picture) return "unverified";
    // Nothing outside the picture is guessed: neither a first frame before it, nor a held last one.
    if (range.fromUs < picture.originUs || range.toUs > picture.endUs) return "uncovered";
    if (!media || !clip?.sourceId) return "failed";
    request.current?.abort();
    const { signal } = (request.current = new AbortController());
    const result = await media.getSpeechSlice(
      projectId,
      clip.sourceId,
      { startUs: String(range.fromUs), endUs: String(range.toUs) },
      { signal },
    );
    if (signal.aborted) return "cancelled";
    if (result.ok) return { originUs: picture.originUs, speech: result.data };
    if (result.status === 404) return "unavailable";
    // The timing may be the reason too, so Retry asks for both again.
    setSource(null);
    setSourceState("error");
    setSourceMessage(localizeWorkspaceMessage(result.message, language));
    return "failed";
  }

  useImperativeHandle(handle, () => ({ toggle, stepFrames, playCut, stopCut }));

  /** `withSpeech` also asks for the timing that a cut needs. */
  async function loadSource(
    withSpeech = false,
  ): Promise<LoadedSource | "unavailable" | "failed" | "cancelled"> {
    if (!media || !clip?.sourceId) return "failed";
    request.current?.abort();
    const { signal } = (request.current = new AbortController());
    setSourceState("loading");
    setSourceMessage(null);
    const result = await media.getMediaPreview(projectId, clip.sourceId, {
      signal,
      ...(withSpeech ? { speechAudio: true } : {}),
    });
    if (signal.aborted) return "cancelled";
    if (!result.ok) {
      setSourceState("error");
      setSourceMessage(localizeWorkspaceMessage(result.message, language));
      return "failed";
    }
    const { proxy, speechAudio, expiresInSeconds } = result.data;
    if (!proxy.available || !proxy.url) {
      setSourceState("unavailable");
      return "unavailable";
    }
    const picture = speechAudio?.picture;
    const loaded: LoadedSource = {
      url: proxy.url,
      clipId: clip.id,
      speech: speechAudio?.available
        ? {
            picture: picture
              ? { originUs: BigInt(picture.originUs), endUs: BigInt(picture.endUs) }
              : null,
            renewAtMs: Date.now() + expiresInSeconds * 1000 * RENEW_AT,
          }
        : null,
    };
    setSource(loaded);
    setSourceState("idle");
    return loaded;
  }

  const active = playing || audition?.status === "playing";
  const auditionText = audition && AUDITION_TEXT[audition.status];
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
            stopCut();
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
            <>
              <video
                ref={video}
                aria-label={copyText("Source preview")}
                className="h-full w-full object-contain"
                src={source.url}
                preload="metadata"
                playsInline
                onLoadedMetadata={(event) => {
                  // A cut can see the metadata before this event, and has moved the picture then.
                  if (cuePlayback.current) return;
                  const at = clock.get();
                  const inside = at >= clipFrom && at < clipFrom + (clipOut - clipIn);
                  const sourceUs = inside ? clipIn + (at - clipFrom) : clipIn;
                  // A cut that is still loading shows its own first frame meanwhile.
                  const originUs = (reviewed.current && source.speech?.picture?.originUs) || 0n;
                  event.currentTarget.currentTime =
                    Number(sourceUs > originUs ? sourceUs - originUs : 0n) / 1_000_000;
                }}
                onPlay={(event) => {
                  // WebKit can resume a picture that a cut has just paused for good.
                  if (!playing && !cuePlayback.current) event.currentTarget.pause();
                }}
                onError={() => {
                  setSource(null);
                  setPlaying(false);
                  setSourceState("error");
                  setSourceMessage(copyText("The preview link expired or failed. Load it again."));
                }}
              />
              {/* One element for every cut: a browser that let the user start it keeps allowing it.
                  Its file is only in this page, and holds one cut. */}
              <audio ref={sound} preload="auto" />
            </>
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
              {illustrative
                ? copyText("Illustrative — not a render")
                : cue
                  ? copyText("Source speech · mono · before edits")
                  : copyText("Source")}
            </span>
          )}
        </div>
      </div>
      {/* The Silences panel announces this. */}
      {auditionText || (cue && (muted || volume === 0)) ? (
        <p
          data-audition-status
          className="ui-caption px-ui-12 pb-ui-4 text-center text-text-secondary"
        >
          {auditionText
            ? copyText(auditionText)
            : copyText("The preview is muted, so this cut makes no sound.")}
        </p>
      ) : null}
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
          aria-label={active ? copyText("Pause") : copyText("Play")}
          aria-keyshortcuts="Space"
          icon={active ? <Pause size={16} /> : <Play size={16} />}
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
