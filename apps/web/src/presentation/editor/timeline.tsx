"use client";

import {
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
  Type,
  Volume2,
  VolumeX,
  AudioLines,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button, IconButton } from "../ui/button";
import { ContextMenu, MenuItem } from "../ui/menu";
import { clockLabel, percent, timecode, type FrameRate } from "./time";
import { type PreviewClock, usePreviewTime } from "./preview-clock";
import { TRACK_NAMES, type TimelineItem, type TrackKind, type TrackLane } from "./track-model";
import styles from "./workspace.module.css";

const icons = { video: Film, audio: AudioLines, text: Type, overlay: Layers, caption: Captions };

export type TrackPreview = { locked?: boolean; muted?: boolean; solo?: boolean; hidden?: boolean };

function TrackHeader({
  lane,
  state,
  onToggle,
}: {
  lane: TrackLane;
  state: TrackPreview;
  onToggle: (key: keyof TrackPreview) => void;
}) {
  const label = TRACK_NAMES[lane.kind];
  const Icon = icons[lane.kind];
  const settings = [
    ["locked", "Lock", state.locked ? Lock : LockOpen],
    ["muted", "Mute", state.muted ? VolumeX : Volume2],
    ["solo", "Solo", null],
    ["hidden", "Hide", state.hidden ? EyeOff : Eye],
  ] as const;
  return (
    <div className={styles.trackHeader} data-kind={lane.kind}>
      <span>
        <Icon size={17} aria-hidden="true" />
        {label}
      </span>
      <div className={styles.trackToggles}>
        {settings.map(([key, action, Glyph]) => (
          <IconButton
            key={key}
            size="sm"
            variant="ghost"
            aria-label={`${action} ${label} track`}
            aria-pressed={Boolean(state[key])}
            title={`${action} ${label} track (editor preview)`}
            disabled={
              (key === "muted" || key === "solo") && !["audio", "video"].includes(lane.kind)
            }
            icon={Glyph ? <Glyph size={16} /> : <span>S</span>}
            onClick={() => onToggle(key)}
          />
        ))}
      </div>
    </div>
  );
}

interface ClipActions {
  select(item: TimelineItem, kind: TrackKind): void;
  canSplit(item: TimelineItem): boolean;
  split(item: TimelineItem): void;
  duplicate?: (item: TimelineItem) => void;
  remove?: (item: TimelineItem) => void;
}

function TimelineClip({
  item,
  kind,
  span,
  selected,
  changed,
  disabled,
  actions,
  fps,
  onFocus,
}: {
  item: TimelineItem;
  kind: TrackKind;
  span: bigint;
  selected: boolean;
  changed: boolean;
  disabled: boolean;
  actions: ClipActions;
  fps: FrameRate;
  onFocus: () => void;
}) {
  const Icon = icons[kind];
  const canSplit = !disabled && actions.canSplit(item);
  function split() {
    if (!disabled && actions.canSplit(item)) actions.split(item);
  }
  return (
    <div
      className={styles.clip}
      data-kind={kind}
      data-selected={selected}
      data-changed={changed}
      style={{
        left: `${percent(item.from, span)}%`,
        width: `${percent(item.to - item.from, span)}%`,
      }}
      onFocus={onFocus}
    >
      <button
        type="button"
        data-clip-id={item.clip && kind === "video" ? item.id : undefined}
        aria-pressed={selected}
        aria-label={item.label}
        title={item.label}
        aria-keyshortcuts={kind === "video" ? "S Shift+F10" : undefined}
        className={styles.clipSelect}
        onClick={() => actions.select(item, kind)}
        onKeyDown={(event) => {
          if (
            event.key.toLowerCase() === "s" &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            kind === "video"
          ) {
            event.preventDefault();
            split();
          }
        }}
      >
        <span>
          <Icon size={15} aria-hidden="true" />
          <bdi>{item.label}</bdi>
          {changed && <span className={styles.changeTag}>AI</span>}
        </span>
        <small dir="ltr">{timecode(item.to - item.from, fps)}</small>
      </button>
      {kind === "video" && (
        <ContextMenu
          className={styles.clipMenu}
          label={`Actions for ${item.label}`}
          heading={item.label}
          icon={<MoreHorizontal size={16} />}
          compact
          siblingTarget
          onOpen={() => actions.select(item, kind)}
        >
          <MenuItem disabled={!canSplit} onSelect={split} shortcut="S">
            Split at playhead
          </MenuItem>
          <MenuItem
            disabled={disabled || !actions.duplicate}
            onSelect={() => actions.duplicate?.(item)}
            shortcut="Alt+D"
          >
            Duplicate clip
          </MenuItem>
          <MenuItem
            tone="destructive"
            disabled={disabled || !actions.remove}
            onSelect={() => actions.remove?.(item)}
            shortcut="Delete"
          >
            Delete clip
          </MenuItem>
        </ContextMenu>
      )}
    </div>
  );
}

export function CurrentTime({ clock, fps }: { clock: PreviewClock; fps: FrameRate }) {
  return (
    <span className={styles.time} dir="ltr">
      {timecode(usePreviewTime(clock), fps)}
    </span>
  );
}

export function TimelineRuler({
  clock,
  span,
  duration,
  fps,
}: {
  clock: PreviewClock;
  span: bigint;
  duration: bigint;
  fps: FrameRate;
}) {
  const current = usePreviewTime(clock);
  const magnitude = span / 5n;
  const divisions = [1n, 2n, 5n, 10n, 15n, 30n, 60n, 120n, 300n, 600n, 1800n].map(
    (n) => n * 1_000_000n,
  );
  const tick = divisions.find((value) => value >= magnitude) ?? (magnitude || 1n);
  const labelCount = Number((span - 1n) / tick) + 1;
  return (
    <div className={styles.ruler}>
      {Array.from({ length: labelCount }, (_, index) => {
        const at = BigInt(index) * tick;
        return (
          <span key={index} style={{ left: `${percent(at, span)}%` }}>
            {clockLabel(at)}
          </span>
        );
      })}
      <input
        aria-label="Timeline scrubber"
        aria-valuetext={timecode(current, fps)}
        type="range"
        min="0"
        max={String(span)}
        step="1"
        value={String(current > duration ? duration : current)}
        disabled={duration === 0n}
        onChange={(event) => {
          const at = BigInt(event.target.value);
          clock.seek(at > duration ? duration : at);
        }}
        onKeyDown={(event) => {
          const multiplier = event.shiftKey ? 10n : 1n;
          const step =
            ((1_000_000n * BigInt(fps.denominator)) / BigInt(fps.numerator)) * multiplier;
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const at = clock.get() + (event.key === "ArrowRight" ? step : -step);
          clock.seek(at < 0n ? 0n : at > duration ? duration : at);
        }}
      />
    </div>
  );
}

function Playhead({ clock, span }: { clock: PreviewClock; span: bigint }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const update = () => {
      if (ref.current) ref.current.style.transform = `translateX(${percent(clock.get(), span)}%)`;
    };
    update();
    return clock.subscribe(update);
  }, [clock, span]);
  return <div className={styles.playhead} ref={ref} aria-hidden="true" />;
}

export function Timeline({
  lanes,
  duration,
  fps,
  clock,
  selected,
  changed,
  flags,
  onFlag,
  actions,
  onTrim,
  onShortcuts,
  editingDisabled,
  timelineId,
  stateSha256,
  empty,
}: {
  lanes: TrackLane[];
  duration: bigint;
  fps: FrameRate;
  clock: PreviewClock;
  selected: string | null;
  changed: ReadonlySet<string>;
  flags: Record<string, TrackPreview>;
  onFlag: (id: string, key: keyof TrackPreview) => void;
  actions: ClipActions;
  onTrim: () => void;
  onShortcuts: () => void;
  editingDisabled: boolean;
  timelineId?: string;
  stateSha256?: string;
  empty: React.ReactNode;
}) {
  const [zoom, setZoom] = useState(1);
  const [focused, setFocused] = useState<string | null>(null);
  const [scroll, setScroll] = useState({ x: 0, width: 0 });
  const viewport = useRef<HTMLDivElement>(null);
  const trackCount = lanes.reduce((sum, lane) => sum + lane.items.length, 0);
  useEffect(() => {
    const node = viewport.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setScroll({ x: node.scrollLeft, width: node.clientWidth }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const span = duration ? (duration * 10n + 8n) / 9n : 50_000_000n;
  const width = BigInt(Math.max(1, Math.round(scroll.width * zoom)));
  const start = (BigInt(Math.max(0, Math.floor(scroll.x - 180))) * span) / width;
  const end = (BigInt(Math.ceil(scroll.x + scroll.width + 180)) * span) / width;
  const windowed = trackCount > 120 && zoom > 1 && scroll.width > 0;
  return (
    <section
      aria-label="Timeline"
      className={styles.timeline}
      data-timeline-id={timelineId}
      data-timeline-sha256={stateSha256}
    >
      <div className={styles.timelineToolbar}>
        <h2>Timeline</h2>
        <CurrentTime clock={clock} fps={fps} />
        <div className={styles.timelineActions}>
          <Button
            variant="ghost"
            size="sm"
            icon={<Scissors size={16} />}
            disabled={!timelineId}
            onClick={onTrim}
          >
            Trim / split
          </Button>
          <Button variant="ghost" size="sm" icon={<Command size={16} />} onClick={onShortcuts}>
            Shortcuts
          </Button>
          <label>
            Zoom{" "}
            <input
              type="range"
              aria-label="Timeline zoom"
              min={1}
              max={10}
              value={zoom}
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
            Fit
          </Button>
        </div>
      </div>
      {timelineId ? (
        <div className={styles.trackBoard}>
          <div className={styles.headers}>
            <div className={styles.trackTitle}>Tracks</div>
            {lanes.map((lane) => (
              <TrackHeader
                key={lane.id}
                lane={lane}
                state={flags[lane.id] ?? {}}
                onToggle={(key) => onFlag(lane.id, key)}
              />
            ))}
          </div>
          <div
            ref={viewport}
            className={styles.axisViewport}
            dir="ltr"
            onScroll={(event) => {
              const node = event.currentTarget;
              setScroll({ x: node.scrollLeft, width: node.clientWidth });
            }}
          >
            <div
              className={styles.axis}
              data-time-direction="ltr"
              style={{ "--zoom": zoom } as CSSProperties}
            >
              <TimelineRuler clock={clock} span={span} duration={duration} fps={fps} />
              {lanes.map((lane) => (
                <div
                  key={lane.id}
                  className={styles.lane}
                  data-kind={lane.kind}
                  data-hidden={flags[lane.id]?.hidden ?? false}
                >
                  {lane.items
                    .filter(
                      (item) =>
                        !windowed ||
                        item.id === focused ||
                        item.id === selected ||
                        (item.to >= start && item.from <= end),
                    )
                    .map((item) => (
                      <TimelineClip
                        key={item.id}
                        item={item}
                        kind={lane.kind}
                        span={span}
                        fps={fps}
                        selected={selected === item.id}
                        changed={changed.has(item.id)}
                        disabled={editingDisabled || Boolean(flags[lane.id]?.locked)}
                        actions={actions}
                        onFocus={() => setFocused(item.id)}
                      />
                    ))}
                </div>
              ))}
              <Playhead clock={clock} span={span} />
            </div>
          </div>
        </div>
      ) : (
        empty
      )}
    </section>
  );
}
