import type { DemoPanelTimeline } from "../../../contracts/demo-panels-port";
import type { CaptionTrack, EditorTimeline } from "../../../editor-contract";
import { captionItems, type TimelineItem } from "../track-model";

export const CAPTION_GUIDES = {
  TikTok: { left: 6, right: 18, top: 10, bottom: 22 },
  Reels: { left: 6, right: 14, top: 14, bottom: 22 },
  Shorts: { left: 6, right: 12, top: 12, bottom: 20 },
} as const;
export type CaptionPlatform = keyof typeof CAPTION_GUIDES;

export function safeZoneLabel(platform: CaptionPlatform) {
  const { left, right, top, bottom } = CAPTION_GUIDES[platform];
  return `${platform} safe-zone guide · L ${left}% · R ${right}% · T ${top}% · B ${bottom}%`;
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
function sidecarTime(us: bigint, separator: string) {
  const ms = us / 1_000n;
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
        const startMs = cue.from / 1000n;
        const endMs = (cue.to + 999n) / 1000n;
        const separator = format === "srt" ? "," : ".";
        const text = (cue.text ?? "")
          .replace(/\s+/gu, " ")
          .trim()
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
        return `${format === "srt" ? `${index + 1}\n` : ""}${sidecarTime(startMs * 1000n, separator)} --> ${sidecarTime(endMs * 1000n, separator)}\n${text}\n`;
      })
      .join("\n")
  );
}

export function demoHighlight(cue: TimelineItem, at: bigint, count: number) {
  return Number(((at - cue.from) * BigInt(count)) / (cue.to - cue.from));
}
