"use client";

import { Captions, LoaderCircle, Maximize, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useEditorCopy } from "../editor/copy";
import { usePreviewTime } from "../editor/preview-clock";
import { frameAt, frameUs, timecode, type FrameRate } from "../editor/time";
import { IconButton } from "../ui/button";
import { Kbd } from "../ui/surfaces";
import type { PlayerClock } from "./player-clock";
import { TransportTime } from "./transport-time";
import { driveVideoFrames, type VideoFrames } from "./video-frames";

const SHORTCUTS: readonly { keys: readonly string[]; action: string }[] = [
  { keys: ["Space"], action: "Play or pause the preview" },
  { keys: [",", "."], action: "Previous or next frame (with Shift: 10 frames)" },
];

function Scrubber({
  clock,
  rate,
  last,
}: {
  clock: PlayerClock;
  rate: FrameRate;
  last: bigint | null;
}) {
  const copyText = useEditorCopy();
  const now = usePreviewTime(clock);
  return (
    // Counts frame indexes, so the native arrow, Home and End keys already move whole frames.
    <input
      type="range"
      aria-label={copyText("Current time")}
      aria-valuetext={copyText("{current} of {duration}", {
        current: timecode(now, rate),
        duration: timecode(last === null ? 0n : frameUs(last + 1n, rate), rate),
      })}
      min={0}
      max={String(last ?? 0n)}
      step={1}
      value={String(last === null ? 0n : frameAt(now, rate))}
      disabled={last === null}
      className="min-h-ui-28 w-full accent-(--color-action-default)"
      onChange={(event) => clock.seek(frameUs(BigInt(event.target.value), rate))}
    />
  );
}

/**
 * Frame-accurate player for a constant-rate, video-only proxy. The clock carries the current time
 * in both directions: other components seek and subscribe through it (see `PlayerClock`).
 */
export function FramePlayer({
  clock,
  rate,
  src,
  poster,
  label,
  captions,
  onError,
}: {
  clock: PlayerClock;
  rate: FrameRate;
  src: string;
  poster?: string | undefined;
  label: string;
  /** The parent keeps `shown`, so the choice survives a player that is removed and shown again. */
  captions?:
    | {
        src: string;
        label: string;
        language: string | undefined;
        shown: boolean;
        onShownChange: (shown: boolean) => void;
      }
    | undefined;
  onError: () => void;
}) {
  const copyText = useEditorCopy();
  const container = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const frames = useRef<VideoFrames>(null);
  const [last, setLast] = useState<bigint | null>(null);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenAvailable, setFullscreenAvailable] = useState(false);
  const [stepped, setStepped] = useState<bigint | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const ready = last !== null;
  const loading = !ready || (waiting && playing);
  const loadingText = copyText("Loading media…");
  const captionsSrc = captions?.src;
  const captionsShown = captions?.shown ?? false;

  useEffect(() => {
    const driver = driveVideoFrames(video.current!, clock, rate, setLast);
    frames.current = driver;
    return () => driver.dispose();
  }, [clock, rate]);

  useEffect(() => {
    const track = video.current?.textTracks?.[0];
    if (track) track.mode = captionsShown ? "showing" : "disabled";
  }, [captionsShown, captionsSrc]);

  useEffect(() => {
    // iPhone browsers have no element full screen.
    setFullscreenAvailable(document.fullscreenEnabled === true);
    const update = () => setFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  // A step has no other spoken result. Waiting for a pause keeps a held key from queueing speech.
  useEffect(() => {
    if (stepped === null) return;
    const timer = setTimeout(() => setAnnouncement(timecode(stepped, rate)), 300);
    return () => clearTimeout(timer);
  }, [stepped, rate]);

  // Short waits are not worth speaking. Clearing the text lets a later wait be announced again.
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setAnnouncement(loadingText), 500);
    return () => {
      clearTimeout(timer);
      setAnnouncement("");
    };
  }, [loading, loadingText]);

  function step(count: number) {
    frames.current?.step(count);
    setStepped(clock.get());
  }

  function toggleFullscreen() {
    if (fullscreen) void document.exitFullscreen().catch(() => {});
    else void container.current?.requestFullscreen().catch(() => {});
  }

  // Single-character shortcuts work only while focus is inside the player (WCAG 2.1.4). The
  // physical comma and period keys are used, as in the editor, so Arabic layouts work too.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!ready || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === " " && !(event.target as Element).closest("button")) {
      event.preventDefault();
      if (!event.repeat) frames.current?.toggle();
    } else if (event.code === "Comma" || event.code === "Period") {
      event.preventDefault();
      step((event.code === "Comma" ? -1 : 1) * (event.shiftKey ? 10 : 1));
    }
  }

  return (
    <section
      ref={container}
      aria-label={label}
      // Lets a click on the picture move focus here, so the shortcuts work after it.
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="grid min-w-0 gap-ui-8 [&:fullscreen]:grid-rows-[minmax(0,1fr)_auto] [&:fullscreen]:bg-surface [&:fullscreen]:p-ui-12"
    >
      <div className="relative min-h-0 overflow-hidden rounded-6 bg-surface-sunken">
        <video
          ref={video}
          aria-label={label}
          className={fullscreen ? "h-full w-full" : "aspect-video w-full"}
          preload="metadata"
          playsInline
          src={src}
          poster={poster}
          onClick={() => frames.current?.toggle()}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEmptied={() => {
            setPlaying(false);
            setWaiting(false);
          }}
          onWaiting={(event) => setWaiting(!event.currentTarget.paused)}
          onPlaying={() => setWaiting(false)}
          onSeeked={() => setWaiting(false)}
          onError={onError}
        >
          {captions && (
            <track
              kind="captions"
              label={captions.label}
              srcLang={captions.language}
              src={captions.src}
            />
          )}
        </video>
        {loading ? (
          // Hidden from screen readers: the status below says the same, once.
          <p
            aria-hidden="true"
            className="ui-caption pointer-events-none absolute start-ui-8 top-ui-8 inline-flex items-center gap-ui-4 rounded-4 bg-black/70 px-ui-8 py-ui-4 text-white"
          >
            <LoaderCircle size={16} className="motion-safe:animate-spin" />
            {loadingText}
          </p>
        ) : null}
      </div>
      {/* Media transport keeps its left-to-right order in RTL, like the editor's. */}
      <div
        role="group"
        aria-label={copyText("Playback controls")}
        dir="ltr"
        data-time-direction="ltr"
        className="grid gap-ui-4"
      >
        <Scrubber clock={clock} rate={rate} last={last} />
        <div className="flex flex-wrap items-center gap-ui-4">
          <IconButton
            aria-label={copyText("Previous frame")}
            aria-keyshortcuts=","
            title={copyText("Previous frame")}
            icon={<SkipBack size={16} />}
            disabled={!ready}
            onClick={() => step(-1)}
          />
          <IconButton
            aria-label={playing ? copyText("Pause") : copyText("Play")}
            aria-keyshortcuts="Space"
            icon={playing ? <Pause size={16} /> : <Play size={16} />}
            disabled={!ready}
            onClick={() => frames.current?.toggle()}
          />
          <IconButton
            aria-label={copyText("Next frame")}
            aria-keyshortcuts="."
            title={copyText("Next frame")}
            icon={<SkipForward size={16} />}
            disabled={!ready}
            onClick={() => step(1)}
          />
          <TransportTime
            clock={clock}
            duration={last === null ? 0n : frameUs(last + 1n, rate)}
            rate={rate}
          />
          <span className="ms-auto inline-flex gap-ui-4">
            {captions ? (
              <IconButton
                aria-label={captions.label}
                aria-pressed={captionsShown}
                title={captions.label}
                className="aria-pressed:border-border-focus"
                icon={<Captions size={16} />}
                onClick={() => captions.onShownChange(!captionsShown)}
              />
            ) : null}
            {fullscreenAvailable ? (
              <IconButton
                aria-label={copyText("Full screen")}
                aria-pressed={fullscreen}
                title={copyText("Full screen")}
                className="aria-pressed:border-border-focus"
                icon={<Maximize size={16} />}
                onClick={toggleFullscreen}
              />
            ) : null}
          </span>
        </div>
      </div>
      <p className="ui-caption text-text-secondary">{copyText("No audio in this preview.")}</p>
      <ul className="ui-caption flex flex-wrap gap-x-ui-16 gap-y-ui-4 text-text-secondary pointer-coarse:hidden">
        {SHORTCUTS.map(({ keys, action }) => (
          <li key={action} className="inline-flex items-center gap-ui-4">
            {keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
            {copyText(action)}
          </li>
        ))}
      </ul>
      <p role="status" className="sr-only" dir="auto">
        {announcement}
      </p>
    </section>
  );
}
