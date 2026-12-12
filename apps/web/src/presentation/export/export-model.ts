import type { ExportsPort } from "../../contracts/exports-port";
import { isDemoId, isUuidV7 } from "../../contracts/identifiers";
import type { EditorRender, EditorTimeline } from "../../editor-contract";

export type ExportMode = "live" | "demo";
export type RenderState = "idle" | "admitting" | "active";
export type ExportBlocker =
  | "unsaved"
  | "missingTimeline"
  | "missingMedia"
  | "checkMedia"
  | "conflict"
  | "readOnly"
  | "renderActive";

export type DemoExportSettings = {
  preset: "reels" | "preview";
  aspect: "9:16" | "1:1" | "16:9";
  quality: "high" | "standard";
  captions: "burn" | "burn-srt" | "burn-vtt" | "srt" | "vtt";
};

export const demoDefaults: DemoExportSettings = {
  preset: "reels",
  aspect: "9:16",
  quality: "high",
  captions: "burn-srt",
};

export const isExportId = (mode: ExportMode, value: unknown): value is string =>
  mode === "demo" ? isDemoId(value) : isUuidV7(value);

export const isTerminalRender = (job: EditorRender) =>
  job.status === "Completed" || job.status === "Failed" || job.status === "Cancelled";

export function demoResolution({ aspect, quality }: DemoExportSettings): string {
  const short = quality === "standard" ? 540 : 1080;
  const long = quality === "standard" ? 960 : 1920;
  if (aspect === "1:1") return `${short} × ${short}`;
  return aspect === "9:16" ? `${short} × ${long}` : `${long} × ${short}`;
}

export function sourceAspect(composition: EditorTimeline["timeline"]["composition"]) {
  const { width, height } = composition;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    return null;
  let a = width;
  let b = height;
  while (b !== 0) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

export function savedDuration(durationUs: string) {
  if (!/^\d{1,19}$/.test(durationUs)) return null;
  const ms = BigInt(durationUs) / 1000n;
  const minutes = String(ms / 60_000n).padStart(2, "0");
  const seconds = String((ms / 1000n) % 60n).padStart(2, "0");
  return `${minutes}:${seconds}.${String(ms % 1000n).padStart(3, "0")}`;
}

// Presentation choices travel with a simulated job as long as its project workspace exists.
const sampleCaptions = new WeakMap<ExportsPort, Map<string, DemoExportSettings["captions"]>>();

export function rememberSampleCaptions(
  exports: ExportsPort,
  jobId: string,
  choice: DemoExportSettings["captions"],
) {
  let choices = sampleCaptions.get(exports);
  if (!choices) {
    choices = new Map();
    sampleCaptions.set(exports, choices);
  }
  choices.set(jobId, choice);
}

export const sampleCaptionsFor = (exports: ExportsPort, jobId: string) =>
  sampleCaptions.get(exports)?.get(jobId);
