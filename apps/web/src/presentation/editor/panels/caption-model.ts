import type { EditorCopy } from "../copy";
import type { DemoPanelTimeline } from "../../../contracts/demo-panels-port";
import type { Language } from "../../../contracts/locale";
import {
  PLATFORM_PRESETS,
  platformName,
  platformPreset,
  type TargetPlatform,
} from "../../../contracts/platform-presets";
import type { CaptionTrack, EditorTimeline } from "../../../editor-contract";
import { captionItems, type TimelineItem } from "../track-model";

/** Safe zone of a configured preset, in percent of the frame. */
export function captionGuide(platform: TargetPlatform) {
  const { left, right, top, bottom } = (platformPreset(platform) ?? PLATFORM_PRESETS[0]!)
    .safeZonePermille;
  return { left: left / 10, right: right / 10, top: top / 10, bottom: bottom / 10 };
}

export function safeZoneLabel(platform: TargetPlatform, copyText: EditorCopy, language: Language) {
  const { left, right, top, bottom } = captionGuide(platform);
  return copyText("{platform} safe-zone guide · L {left}% · R {right}% · T {top}% · B {bottom}%", {
    platform: platformName(platform, language),
    left,
    right,
    top,
    bottom,
  });
}

export const captionLanguage = (text: string) => (/\p{Script=Arabic}/u.test(text) ? "ar" : "en");
export const blockText = (block: CaptionTrack["blocks"][number]) =>
  block.lines.map((line) => line.map((word) => word.text).join(" ")).join("\n");

export function demoCaptionView(stored: DemoPanelTimeline): EditorTimeline {
  const panels = stored.demoPanels;
  if (!panels?.captionStyles && !panels?.corrections) return stored;
  return {
    ...stored,
    timeline: {
      ...stored.timeline,
      captionsV1:
        stored.timeline.captionsV1?.map((track) => ({
          ...track,
          style: panels.captionStyles?.[track.id] ?? track.style,
          blocks: track.blocks.map((block, index) => {
            const correction = panels.corrections?.[track.id]?.[index];
            if (!correction) return block;
            const { startUs, endUs, text } = correction;
            return { startUs, endUs, lines: [[{ startUs, endUs, text, confidence: null }]] };
          }),
        })) ?? [],
    },
  };
}

export type SidecarFormat = "srt" | "vtt";
function sidecarTime(ms: bigint, separator: string) {
  const seconds = ms / 1000n;
  const two = (value: bigint) => String(value).padStart(2, "0");
  return `${two(seconds / 3600n)}:${two((seconds / 60n) % 60n)}:${two(seconds % 60n)}${separator}${String(ms % 1000n).padStart(3, "0")}`;
}

/** Sidecars contain retained composition cues; source ASR and its timestamps stay intact. */
export function serializeSidecar(stored: DemoPanelTimeline, format: SidecarFormat): string {
  const cues = captionItems(demoCaptionView(stored)).filter((cue) => cue.text?.trim());
  if (!cues.length) throw new Error("There are no retained sample captions to export.");
  return (
    (format === "vtt" ? "WEBVTT\n\n" : "") +
    cues
      .map((cue, index) => {
        // Round outward to whole milliseconds so positive-length cues remain visible.
        const startMs = cue.from / 1000n;
        const endMs = (cue.to + 999n) / 1000n;
        const separator = format === "srt" ? "," : ".";
        const line = (cue.text ?? "").replace(/\s+/gu, " ").trim();
        const text =
          format === "srt"
            ? line.replaceAll("-->", "→")
            : line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
        return `${format === "srt" ? `${index + 1}\n` : ""}${sidecarTime(startMs, separator)} --> ${sidecarTime(endMs, separator)}\n${text}\n`;
      })
      .join("\n")
  );
}

export function demoHighlight(cue: TimelineItem, at: bigint, count: number) {
  return Number(((at - cue.from) * BigInt(count)) / (cue.to - cue.from));
}
