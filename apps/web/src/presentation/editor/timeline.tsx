"use client";

import { useEditorCopy } from "./copy";

import {
  AudioLines,
  Captions,
  Command,
  Eye,
  EyeOff,
  Film,
  Layers,
  Lock,
  LockOpen,
  MoreHorizontal,
  Scissors,
  Sparkles,
  Type,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { contentLanguage } from "../text/content-language";
import { cn } from "../cn";
import { Button } from "../ui/button";
import { ClipMenu, type ClipMenuAction, type ClipMenuOpening } from "./clip-menu";
import { type PreviewClock, usePreviewTime } from "./preview-clock";
import {
  clampUs,
  clockLabel,
  frameAt,
  frameUs,
  nominalFps,
  percent,
  seconds,
  snapToFrame,
  stepFrameIndex,
  timecode,
  type FrameRate,
} from "./time";
import type { TimelineItem, TrackKind, TrackLane } from "./track-model";

const icons = { video: Film, audio: AudioLines, text: Type, overlay: Layers, caption: Captions };

const tone: Record<TrackKind, string> = {
  video: "bg-track-video-surface text-track-video-text border-track-video-text/40",
  audio: "bg-track-audio-surface text-track-audio-text border-track-audio-text/40",
  text: "bg-track-text-surface text-track-text-text border-track-text-text/40",
  overlay: "bg-track-overlay-surface text-track-overlay-text border-track-overlay-text/40",
  caption: "bg-track-caption-surface text-track-caption-text border-track-caption-text/40",
};

/** View-only lane settings. They change this editor view and the preview, never the saved timeline. */
export interface LaneFlags {
  locked?: boolean;
  muted?: boolean;
  solo?: boolean;
  hidden?: boolean;
}

/**
 * Trim handles appear only on a selected clip at least this wide (px), so the two 6 px handles
 * never cover the clip's own click and context-menu target. Narrower clips trim through the
 * inspector fields or the [ and ] keys.
 */
const MIN_HANDLE_CLIP_PX = 32;

/** Above this many items in a lane, only items near the visible time range are mounted. */
const WINDOW_THRESHOLD = 150;
const LANE_HEIGHT = "h-ui-44";

function TrackHeader({
  lane,
  flags,
  onToggle,
}: {
  lane: TrackLane;
  flags: LaneFlags;
  onToggle: (key: keyof LaneFlags) => void;
}) {
  const copyText = useEditorCopy();
  const Icon = icons[lane.kind];
  const track = lane.name.replace(/^Video(?= \d+$)/, copyText("Video"));
  const name = copyText(track);
  const audible = lane.kind === "video" || lane.kind === "audio";
  const toggles: { key: keyof LaneFlags; label: string; icon: ReactNode; disabled?: boolean }[] = [
    {
      key: "locked",
      label: copyText("Lock {track} track", { track: name }),
      icon: flags.locked ? <Lock size={15} /> : <LockOpen size={15} />,
    },
    {
      key: "muted",
      label: copyText("Mute {track} track", { track: name }),
      icon: flags.muted ? <VolumeX size={15} /> : <Volume2 size={15} />,
      disabled: !audible,
    },
    {
      key: "solo",
      label: copyText("Solo {track} track", { track: name }),
      icon: <span className="timecode text-[11px] font-semibold">S</span>,
      disabled: !audible,
    },
    {
      key: "hidden",
      label: copyText("Hide {track} track", { track: name }),
      icon: flags.hidden ? <EyeOff size={15} /> : <Eye size={15} />,
    },
  ];
  return (
    <div
      role="group"
      aria-label={copyText("{track} track", { track: name })}
      data-kind={lane.kind}
      className={cn(
        LANE_HEIGHT,
        "flex items-center justify-between gap-ui-4 border-b border-border-default px-ui-8",
      )}
    >
      <span className="ui-label flex min-w-0 items-center gap-ui-4 truncate">
        <Icon size={16} aria-hidden="true" className={tone[lane.kind].split(" ")[1]} />
        {name}
      </span>
      <span className="flex shrink-0 items-center">
        {toggles.map((toggle) => (
          <button
            key={toggle.key}
            type="button"
            aria-label={toggle.label}
            aria-pressed={Boolean(flags[toggle.key])}
            disabled={toggle.disabled}
            title={copyText("{label} (view setting, not saved)", { label: toggle.label })}
            onClick={() => onToggle(toggle.key)}
            className="grid size-ui-24 place-items-center rounded-4 text-text-secondary hover:bg-action-neutral-hover hover:text-text-primary disabled:opacity-40 aria-pressed:bg-action-neutral-pressed aria-pressed:text-text-primary"
          >
            <span aria-hidden="true">{toggle.icon}</span>
          </button>
        ))}
      </span>
    </div>
  );
}

function Playhead({ clock, span }: { clock: PreviewClock; span: bigint }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Position is written directly as a transform: no React render and no layout per frame.
    const update = () => {
      if (ref.current) ref.current.style.transform = `translateX(${percent(clock.get(), span)}%)`;
    };
    update();
    return clock.subscribe(update);
  }, [clock, span]);
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 start-0 w-full will-change-transform"
      style={{ insetInlineStart: 0, left: 0 }}
    >
      <div className="absolute inset-y-0 left-0 w-0.5 -translate-x-1/2 bg-timeline-playhead">
        <div className="absolute -top-0.5 left-1/2 size-ui-12 -translate-x-1/2 rounded-full bg-timeline-playhead" />
      </div>
    </div>
  );
}

function Ruler({
  clock,
  span,
  duration,
  rate,
  zoom,
}: {
  clock: PreviewClock;
  span: bigint;
  duration: bigint;
  rate: FrameRate;
  zoom: number;
}) {
  const copyText = useEditorCopy();
  const current = usePreviewTime(clock);
  const visible = span / BigInt(Math.max(1, zoom));
  const divisions = [1n, 2n, 5n, 10n, 15n, 30n, 60n, 120n, 300n, 600n, 1800n, 3600n].map(
    (n) => n * 1_000_000n,
  );
  // About six labelled ticks per visible width; beyond an hour, whole hours (so very long
  // timelines never mount millions of ticks).
  const hour = 3600_000_000n;
  const tick =
    divisions.find((value) => value * 6n >= visible) ?? ((visible / 6n + hour - 1n) / hour) * hour;
  const count = Number(span / tick) + 1;

  const tickLayer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const layer = tickLayer.current;
    if (!layer) return;
    const labels = Array.from(layer.querySelectorAll<HTMLElement>(".timecode"));
    const update = () => {
      // Read the boxes after right-edge alignment. Work backwards to keep the final label
      // when it crowds its neighbour. Hidden text keeps its box so it can reappear on resize.
      const bounds = labels.map((label) => label.getBoundingClientRect());
      let nextLeft = Infinity;
      for (let index = labels.length - 1; index >= 0; index -= 1) {
        const { left, right } = bounds[index]!;
        const overlaps = right > nextLeft;
        labels[index]!.style.visibility = overlaps ? "hidden" : "";
        if (!overlaps) nextLeft = left;
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(layer);
    // Font loading and text scaling can change label widths without resizing the ruler.
    for (const label of labels) observer.observe(label);
    return () => observer.disconnect();
  }, [span, tick]);
  return (
    <div className="relative h-ui-28 border-b border-border-default bg-surface-sunken">
      {/* Clip only the decorative layer. The scrubber keeps its own focus indicator. */}
      <div
        ref={tickLayer}
        aria-hidden="true"
        className="absolute inset-0 overflow-clip [container-type:inline-size]"
      >
        {Array.from({ length: count }, (_, index) => {
          const at = BigInt(index) * tick;
          const position = percent(at, span);
          return (
            <Fragment key={index}>
              <span
                className="absolute inset-y-0 w-px bg-border-strong"
                style={{ left: `min(${position}%, calc(100% - 1px))` }}
              />
              <span
                className="timecode absolute top-0 w-max whitespace-nowrap px-ui-4 text-[11px] leading-6 text-text-secondary"
                style={{
                  left: `${position}%`,
                  // cqw measures the ruler and the percentage measures this label's own width.
                  transform: `translateX(min(0px, calc(${100 - position}cqw - 100%)))`,
                }}
              >
                {clockLabel(at)}
              </span>
            </Fragment>
          );
        })}
      </div>
      {/*
        The range input counts frame indexes, not microseconds: an index stays far below 2^53 for
        any duration the API accepts (2^53 µs is about 2.7e11 frames at 30 fps), so the browser's
        double-precision value is exact. Microseconds stay BigInt and come from frameUs().
      */}
      <input
        type="range"
        aria-label={copyText("Timeline scrubber")}
        aria-valuetext={copyText("{current} of {duration}", {
          current: timecode(current, rate),
          duration: timecode(duration, rate),
        })}
        min="0"
        max={String(frameAt(span, rate))}
        step="1"
        value={String(frameAt(current > duration ? duration : current, rate))}
        disabled={duration === 0n}
        className="absolute inset-0 h-full w-full cursor-ew-resize appearance-none bg-transparent opacity-0 focus-visible:opacity-100 [&::-webkit-slider-thumb]:size-0"
        // QA-UII1-3: the global focus ring sits outside the element, where the timeline's scroll
        // container clips it at desktop widths. Draw it inside instead (unlayered rules beat
        // utilities, so this is an inline style).
        style={{ outlineOffset: "calc(-1 * var(--border-2))" }}
        onChange={(event) => {
          if (!/^[0-9]+$/.test(event.target.value)) return;
          const at = frameUs(BigInt(event.target.value), rate);
          clock.seek(clampUs(snapToFrame(clampUs(at, duration), rate), duration));
        }}
        onKeyDown={(event) => {
          let next: bigint | null = null;
          const now = clock.get();
          // Arrows step one frame (Shift: ten); Page keys step one timecode second, which is a
          // whole number of frames (the nominal rate), so repeated presses never drift.
          const frames =
            event.key === "PageUp" || event.key === "PageDown"
              ? nominalFps(rate)
              : event.shiftKey
                ? 10n
                : 1n;
          if (event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "PageUp")
            next = stepFrameIndex(now, frames, rate, duration);
          else if (
            event.key === "ArrowLeft" ||
            event.key === "ArrowDown" ||
            event.key === "PageDown"
          )
            next = stepFrameIndex(now, -frames, rate, duration);
          else if (event.key === "Home") next = 0n;
          else if (event.key === "End") next = duration;
          if (next === null) return;
          event.preventDefault();
          clock.seek(clampUs(snapToFrame(clampUs(next, duration), rate), duration));
        }}
      />
    </div>
  );
}

export interface ClipHandlers {
  select(item: TimelineItem): void;
  /** Actions shown in the clip's context menu, in order. */
  actions(item: TimelineItem): ClipMenuAction[];
  /** Keyboard shortcuts while a clip has focus. Return true when handled. */
  shortcut(item: TimelineItem, event: KeyboardEvent<HTMLButtonElement>): boolean;
  /** Pointer drag on a trim handle updates the draft (never saves). */
  dragTrim?(item: TimelineItem, edge: "start" | "end", atUs: bigint): void;
}

function localizedClipLabel(label: string, translate: (value: string) => string) {
  return label.replace(/^Clip(?= \d+$)/, translate("Clip"));
}

function Clip({
  item,
  kind,
  span,
  rate,
  selected,
  aiChanged,
  locked,
  editable,
  handlers,
  onMenu,
}: {
  item: TimelineItem;
  kind: TrackKind;
  span: bigint;
  rate: FrameRate;
  selected: boolean;
  aiChanged: boolean;
  locked: boolean;
  editable: boolean;
  handlers: ClipHandlers;
  onMenu: (item: TimelineItem, opening: ClipMenuOpening) => void;
}) {
  const copyText = useEditorCopy();
  const Icon = icons[kind];
  const button = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const video = kind === "video" && item.clip;
  const wantsHandles = Boolean(video && selected && editable && !locked && handlers.dragTrim);
  const [wideEnough, setWideEnough] = useState(false);
  // Measure only the clip that could show handles (the selected one), and follow zoom changes.
  useEffect(() => {
    const node = frame.current;
    if (!wantsHandles || !node) return;
    const update = () => setWideEnough(node.getBoundingClientRect().width >= MIN_HANDLE_CLIP_PX);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [wantsHandles]);
  const width = percent(item.to - item.from, span);
  const labelId = useId();
  const captionPrefixId = useId();
  const label = item.clip ? localizedClipLabel(item.label, copyText) : item.label;
  const description = item.clip
    ? copyText("{clip}, source {from} to {to} seconds, at {start} seconds", {
        clip: label,
        from: seconds(item.clip.inPoint),
        to: seconds(item.clip.outPoint),
        start: seconds(item.clip.timelineStartUs),
      }) +
      (aiChanged ? copyText(", changed by the assistant") : "") +
      (locked ? copyText(", track locked") : "")
    : undefined;

  function drag(edge: "start" | "end", event: PointerEvent<HTMLSpanElement>) {
    // Only the primary button drags; a right click must reach the clip's context menu.
    if (event.button !== 0) return;
    const axis = (event.currentTarget.closest("[data-axis]") as HTMLElement | null) ?? null;
    if (!axis || !handlers.dragTrim) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (moveEvent: globalThis.PointerEvent) => {
      const rect = axis.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (moveEvent.clientX - rect.left) / rect.width));
      const at = (span * BigInt(Math.round(ratio * 1_000_000))) / 1_000_000n;
      handlers.dragTrim?.(item, edge, snapToFrame(at, rate));
    };
    const stop = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", stop);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", stop);
  }

  return (
    <div
      ref={frame}
      className={cn(
        "absolute inset-y-ui-4 flex min-w-ui-8 overflow-hidden rounded-6 border",
        tone[kind],
        selected && "border-2 border-timeline-selection ring-2 ring-timeline-selection/40",
        aiChanged && "border-status-ai-text bg-status-ai-surface",
      )}
      data-kind={kind}
      data-selected={selected || undefined}
      data-ai-changed={aiChanged || undefined}
      style={{ left: `${percent(item.from, span)}%`, width: `${width}%` }}
    >
      <button
        ref={button}
        type="button"
        data-clip-id={video ? item.id : undefined}
        aria-pressed={kind === "video" ? selected : undefined}
        aria-label={description}
        aria-labelledby={!item.clip ? `${captionPrefixId} ${labelId}` : undefined}
        aria-keyshortcuts={video ? "S Shift+F10 [ ]" : undefined}
        className="flex min-w-0 flex-1 flex-col items-start justify-center gap-0.5 px-ui-8 text-start outline-offset-[-2px]"
        onClick={() => handlers.select(item)}
        onContextMenu={(event) => {
          if (!video) return;
          event.preventDefault();
          handlers.select(item);
          onMenu(item, {
            anchor: event.currentTarget,
            point: { x: event.clientX, y: event.clientY },
          });
        }}
        onKeyDown={(event) => {
          if (video && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
            event.preventDefault();
            handlers.select(item);
            onMenu(item, { anchor: event.currentTarget });
            return;
          }
          if (handlers.shortcut(item, event)) event.preventDefault();
        }}
      >
        <span className="ui-label flex w-full min-w-0 items-center gap-ui-4">
          <Icon size={14} aria-hidden="true" className="shrink-0" />
          {!item.clip && (
            <span id={captionPrefixId} className="sr-only">
              {copyText("Caption:")}
            </span>
          )}
          <bdi id={labelId} className="truncate" dir="auto" lang={contentLanguage(label)}>
            {label}
          </bdi>
          {aiChanged ? (
            <span className="ms-auto inline-flex items-center gap-0.5 rounded-4 bg-status-ai-text px-1 text-[10px] font-semibold text-text-inverse">
              <Sparkles size={10} aria-hidden="true" />
              {copyText("AI")}
            </span>
          ) : null}
        </span>
        {width > 4 ? (
          <span className="timecode text-[11px] opacity-90" dir="ltr">
            {timecode(item.to - item.from, rate)}
          </span>
        ) : null}
      </button>
      {wantsHandles && wideEnough ? (
        <>
          <span
            aria-hidden="true"
            title={copyText("Drag to set the trim start draft")}
            className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize bg-timeline-selection"
            data-trim-handle="start"
            onPointerDown={(event) => drag("start", event)}
          />
          <span
            aria-hidden="true"
            title={copyText("Drag to set the trim end draft")}
            className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize bg-timeline-selection"
            data-trim-handle="end"
            onPointerDown={(event) => drag("end", event)}
          />
        </>
      ) : null}
      {video && width > 3 ? (
        <button
          type="button"
          aria-label={copyText("Actions for {item}", { item: label })}
          aria-haspopup="menu"
          className="m-ui-4 grid size-ui-24 shrink-0 place-items-center self-start rounded-4 hover:bg-action-neutral-hover"
          onClick={(event) => {
            handlers.select(item);
            onMenu(item, { anchor: event.currentTarget });
          }}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function CurrentTime({ clock, rate }: { clock: PreviewClock; rate: FrameRate }) {
  return (
    <span className="timecode text-status-warning-text" dir="ltr">
      {timecode(usePreviewTime(clock), rate)}
    </span>
  );
}

export function Timeline({
  timelineId,
  stateSha256,
  lanes,
  duration,
  lanesDuration,
  rate,
  clock,
  selectedId,
  aiChanged,
  flags,
  onFlag,
  handlers,
  editable,
  emptyLaneText,
  onTrimSplit,
  onShortcuts,
  menuFooter,
  variant = "full",
}: {
  variant?: "full" | "scrubber";
  timelineId: string;
  stateSha256: string;
  lanes: TrackLane[];
  /** The end of the version in the preview, which the scrubber reaches. */
  duration: bigint;
  /** The end of the version in the lanes. It differs while a draft on an older one is kept. */
  lanesDuration: bigint;
  rate: FrameRate;
  clock: PreviewClock;
  selectedId: string | null;
  aiChanged: ReadonlySet<string>;
  flags: Record<string, LaneFlags>;
  onFlag: (laneId: string, key: keyof LaneFlags) => void;
  handlers: ClipHandlers;
  editable: boolean;
  emptyLaneText: (kind: TrackKind) => string;
  onTrimSplit: () => void;
  onShortcuts: () => void;
  menuFooter?: ReactNode;
}) {
  const copyText = useEditorCopy();
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState({ x: 0, width: 0 });
  const [menu, setMenu] = useState<{ item: TimelineItem; opening: ClipMenuOpening } | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const longest = duration > lanesDuration ? duration : lanesDuration;
  const span = longest > 0n ? (longest * 10n + 8n) / 9n : 50_000_000n;

  useEffect(() => {
    const node = viewport.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setView({ x: node.scrollLeft, width: node.clientWidth }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Keep the playhead in view while playing or stepping, without re-rendering the timeline.
  useEffect(
    () =>
      clock.subscribe(() => {
        const node = viewport.current;
        if (!node || zoom === 1) return;
        const inner = node.scrollWidth;
        const x = (Number((clock.get() * 10_000n) / span) / 10_000) * inner;
        if (x < node.scrollLeft || x > node.scrollLeft + node.clientWidth)
          node.scrollLeft = Math.max(0, x - node.clientWidth / 3);
      }),
    [clock, span, zoom],
  );

  const range = useMemo(() => {
    if (view.width === 0) return null;
    const inner = BigInt(Math.max(1, Math.round(view.width * zoom)));
    const margin = view.width / 2;
    const from = (BigInt(Math.max(0, Math.floor(view.x - margin))) * span) / inner;
    const to = (BigInt(Math.ceil(view.x + view.width + margin)) * span) / inner;
    return { from, to };
  }, [view, zoom, span]);

  const closeMenu = useCallback(() => setMenu(null), []);
  // The selected clip's menu is also reachable from the toolbar, for clips too narrow for "…".
  const selectedItem = useMemo(
    () =>
      lanes
        .find((lane) => lane.kind === "video")
        ?.items.find((item) => item.id === selectedId && item.clip) ?? null,
    [lanes, selectedId],
  );
  const solo = lanes.some((lane) => flags[lane.id]?.solo);

  return (
    <section
      aria-label={copyText("Timeline")}
      data-timeline-id={timelineId}
      data-timeline-sha256={stateSha256}
      className="flex min-h-0 min-w-0 flex-col border-t border-border-default bg-bg"
    >
      <div className="flex flex-wrap items-center gap-x-ui-12 gap-y-ui-4 border-b border-border-default px-ui-12 py-ui-4">
        <h2 className="text-base font-semibold">{copyText("Timeline")}</h2>
        <CurrentTime clock={clock} rate={rate} />
        <div
          role="toolbar"
          aria-label={copyText("Timeline tools")}
          className="ms-auto flex flex-wrap items-center gap-ui-8"
        >
          <Button variant="ghost" size="sm" icon={<Scissors size={16} />} onClick={onTrimSplit}>
            {copyText("Trim / split")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<MoreHorizontal size={16} />}
            aria-haspopup="menu"
            disabled={!selectedItem}
            onClick={(event) => {
              if (selectedItem)
                setMenu({ item: selectedItem, opening: { anchor: event.currentTarget } });
            }}
          >
            {copyText("Clip actions")}
          </Button>
          <Button variant="ghost" size="sm" icon={<Command size={16} />} onClick={onShortcuts}>
            {copyText("Shortcuts")}
          </Button>
          {variant === "scrubber" ? null : (
            <>
              <label className="ui-label flex items-center gap-ui-8">
                {copyText("Zoom") + " "}
                <input
                  type="range"
                  aria-label={copyText("Timeline zoom")}
                  aria-valuetext={`${zoom}×`}
                  min={1}
                  max={16}
                  step={1}
                  value={zoom}
                  className="w-28 accent-(--color-action-default)"
                  onChange={(event) => setZoom(Number(event.target.value))}
                />
              </label>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setZoom(1);
                  if (viewport.current) viewport.current.scrollLeft = 0;
                }}
              >
                {copyText("Fit")}
              </Button>
            </>
          )}
        </div>
      </div>
      {variant === "scrubber" ? (
        <div className="grid gap-ui-8 p-ui-12" dir="ltr" data-time-direction="ltr">
          <Ruler clock={clock} span={span} duration={duration} rate={rate} zoom={1} />
          <p className="ui-caption text-text-secondary" dir="auto">
            {copyText(
              "Multi-track editing needs a larger screen. Use the exact trim and split fields here, or open this project on a desktop for the full timeline.",
            )}
          </p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(9rem,13rem)_1fr] overflow-y-auto">
          <div className="border-e border-border-default bg-surface">
            <div className="ui-caption flex h-ui-28 items-center border-b border-border-default px-ui-8 text-text-secondary">
              {copyText("Tracks")}
            </div>
            {lanes.map((lane) => (
              <TrackHeader
                key={lane.id}
                lane={lane}
                flags={flags[lane.id] ?? {}}
                onToggle={(key) => onFlag(lane.id, key)}
              />
            ))}
          </div>
          {/* Time always runs left to right, also in right-to-left interfaces. */}
          <div
            ref={viewport}
            dir="ltr"
            data-time-direction="ltr"
            className="min-w-0 overflow-x-auto overflow-y-hidden"
            onScroll={(event) => {
              const node = event.currentTarget;
              setView({ x: node.scrollLeft, width: node.clientWidth });
            }}
          >
            <div
              data-axis
              className="relative min-w-full"
              style={{ width: `${zoom * 100}%` } as CSSProperties}
            >
              <Ruler clock={clock} span={span} duration={duration} rate={rate} zoom={zoom} />
              {lanes.map((lane) => {
                const laneFlags = flags[lane.id] ?? {};
                const windowed = lane.items.length > WINDOW_THRESHOLD && range !== null;
                const items = windowed
                  ? lane.items.filter(
                      (item) =>
                        item.id === selectedId || (item.to >= range.from && item.from <= range.to),
                    )
                  : lane.items;
                return (
                  <div
                    key={lane.id}
                    data-kind={lane.kind}
                    data-hidden={laneFlags.hidden || undefined}
                    data-muted={laneFlags.muted || (solo && !laneFlags.solo) || undefined}
                    className={cn(
                      LANE_HEIGHT,
                      "relative border-b border-border-default [contain:layout_paint]",
                      laneFlags.hidden && "opacity-40",
                    )}
                  >
                    {lane.items.length === 0 ? (
                      <span className="ui-caption absolute inset-0 flex items-center px-ui-12 text-text-muted">
                        {emptyLaneText(lane.kind)}
                      </span>
                    ) : (
                      items.map((item) => (
                        <Clip
                          key={item.id}
                          item={item}
                          kind={lane.kind}
                          span={span}
                          rate={rate}
                          selected={item.id === selectedId}
                          aiChanged={aiChanged.has(item.id)}
                          locked={Boolean(laneFlags.locked)}
                          editable={editable}
                          handlers={handlers}
                          onMenu={(target, opening) => setMenu({ item: target, opening })}
                        />
                      ))
                    )}
                  </div>
                );
              })}
              <Playhead clock={clock} span={span} />
            </div>
          </div>
        </div>
      )}
      <ClipMenu
        label={
          menu
            ? copyText("Actions for {item}", {
                item: localizedClipLabel(menu.item.label, copyText),
              })
            : copyText("Clip actions")
        }
        heading={menu ? localizedClipLabel(menu.item.label, copyText) : ""}
        opening={menu?.opening ?? null}
        actions={menu ? handlers.actions(menu.item) : []}
        onClose={closeMenu}
        footer={menuFooter}
      />
    </section>
  );
}
