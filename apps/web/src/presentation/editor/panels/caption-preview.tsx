"use client";

import { useEditorCopy } from "../copy";

import type { TargetPlatform } from "../../../contracts/platform-presets";
import type { CaptionStyle } from "../../../editor-contract";
import { cn } from "../../cn";
import { usePreferences } from "../../preferences-provider";
import { usePreviewTime, type PreviewClock } from "../preview-clock";
import type { TimelineItem } from "../track-model";
import { captionGuide, captionLanguage, demoHighlight, safeZoneLabel } from "./caption-model";
import { isHexColor } from "./caption-style";
import { panelNote } from "./panel-ui";

export function CaptionText({ text }: { text: string }) {
  const lang = captionLanguage(text);
  return (
    <bdi lang={lang} dir="auto" className="overflow-anywhere whitespace-pre-line">
      {text}
    </bdi>
  );
}

/** Physical percentages describe the video frame, independent of interface direction. */
export function SafeZoneFrame({ platform }: { platform: TargetPlatform }) {
  const zone = captionGuide(platform);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute rounded-4 border border-dashed border-white"
      style={{
        left: `${zone.left}%`,
        right: `${zone.right}%`,
        top: `${zone.top}%`,
        bottom: `${zone.bottom}%`,
      }}
    />
  );
}

function SampleText({
  text,
  style,
  active,
  compact,
}: {
  text: string;
  style: CaptionStyle;
  active: number;
  compact?: boolean;
}) {
  const lang = captionLanguage(text);
  const direction = style.direction === "auto" ? "auto" : style.direction;
  const parts = text.split(/(\s+)/u);
  return (
    <div
      className="pointer-events-none absolute inset-x-ui-8 flex justify-center"
      style={{ bottom: `${14 + style.marginPermille / 10}%` }}
    >
      <p
        dir={direction}
        lang={lang}
        className={cn(
          "max-w-full rounded-6 px-ui-8 py-ui-4 text-center leading-snug break-words [unicode-bidi:isolate]",
          lang === "ar" && "font-arabic",
        )}
        style={{
          color: isHexColor(style.color) ? style.color : "#ffffff",
          backgroundColor: isHexColor(style.background) ? style.background : "#000000",
          fontSize: `clamp(0.875rem, ${style.fontSize / (compact ? 13 : 9)}cqi, ${compact ? 1.125 : 2}rem)`,
          textShadow: style.shadowPx
            ? `0 ${style.shadowPx}px ${style.shadowPx}px ${style.outline}`
            : undefined,
        }}
      >
        {active < 0 ? (
          text
        ) : (
          <>
            <span className="sr-only">{text}</span>
            <span aria-hidden="true">
              {parts.map((part, index) =>
                index === active * 2 ? (
                  <span
                    key={index}
                    className="underline decoration-2 underline-offset-2"
                    style={{ color: isHexColor(style.highlight) ? style.highlight : "inherit" }}
                    data-active-caption-word
                  >
                    {part}
                  </span>
                ) : (
                  part
                ),
              )}
            </span>
          </>
        )}
      </p>
    </div>
  );
}

export function CaptionGuide({
  platform,
  style,
  text,
  highlight,
  demo,
}: {
  platform: TargetPlatform;
  style: CaptionStyle;
  text: string;
  highlight: boolean;
  demo: boolean;
}) {
  const copyText = useEditorCopy();
  const { language } = usePreferences();
  return (
    <figure className="grid gap-ui-8">
      <div className="relative isolate overflow-hidden rounded-6 bg-[#29252a] [container-type:inline-size] aspect-[16/9]">
        <SafeZoneFrame platform={platform} />
        <SampleText style={style} text={text} active={highlight ? 0 : -1} compact />
      </div>
      <figcaption className={panelNote} dir="auto">
        <bdi dir="auto">{safeZoneLabel(platform, copyText, language)}</bdi>
        <span className="block">
          {demo ? copyText("Illustrative demo style sample") : copyText("Caption style sample")}
          {highlight ? ` · ${copyText("Simulated word highlight")}` : ""}
        </span>
      </figcaption>
    </figure>
  );
}

export function DemoCaptionOverlay({
  clock,
  items,
  tracks,
  highlight,
}: {
  clock: PreviewClock;
  items: readonly TimelineItem[];
  tracks: ReadonlyMap<string, CaptionStyle>;
  highlight: boolean;
}) {
  const now = usePreviewTime(clock);
  const current = items.find((item) => item.from <= now && now < item.to);
  const style = current?.captionTrackId ? tracks.get(current.captionTrackId) : null;
  if (!current?.text || !style) return null;
  const words = current.text.trim().split(/\s+/u);
  return (
    <SampleText
      text={current.text.trim()}
      style={style}
      active={highlight ? demoHighlight(current, now, words.length) : -1}
    />
  );
}
