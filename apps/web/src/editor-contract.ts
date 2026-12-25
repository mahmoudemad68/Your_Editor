import type { ApiResult } from "./project-contract";

export interface EditorTimeline {
  timeline: {
    captionsV1?: CaptionTrack[];
    id: string;
    projectId: string;
    composition: {
      width: number;
      height: number;
      durationUs: string;
      frameRate: { numerator: string; denominator: string };
    };
    tracks: {
      id: string;
      clips: {
        id: string;
        sourceId: string | null;
        inPoint: string;
        outPoint: string;
        timelineStartUs: string;
      }[];
    }[];
  };
  stateSha256: string;
}
export interface CaptionStyle {
  color: string;
  background: string;
  highlight: string;
  outline: string;
  outlinePx: number;
  shadowPx: number;
  font: "DejaVu Sans";
  fontSize: number;
  direction: "auto" | "ltr" | "rtl";
  preset: "vertical" | "square" | "landscape";
  marginPermille: number;
}
export interface CaptionTrack {
  id: string;
  assetId: string;
  sourceSha256: string;
  style: CaptionStyle;
  evidence: { kind: "media-analysis" | "human-timed"; documentSha256: string; version: string };
  blocks: {
    startUs: string;
    endUs: string;
    lines: { text: string; startUs: string; endUs: string; confidence: number | null }[][];
  }[];
}
/** Closed codes of the API. `render_failed` stands for every failure without its own code. */
export type EditorRenderFailure =
  | "render_output_size_invalid"
  | "render_output_container_invalid"
  | "render_output_resolution_invalid"
  | "render_output_frame_rate_invalid"
  | "render_output_duration_invalid"
  | "render_output_streams_invalid"
  | "render_output_loudness_invalid"
  | "render_output_music_level_invalid"
  | "render_text_glyphs_missing"
  | "render_failed";
export interface EditorRender {
  jobId: string;
  status: "Queued" | "Running" | "Retrying" | "Completed" | "Failed" | "Cancelled";
  attempt: number;
  updatedAt: string;
  /** Set only on a failed render. The API sends null otherwise; demo and older data omit it. */
  failureReason?: EditorRenderFailure | null;
}
export interface EditorDownload {
  previewUrl: string;
  downloadUrl: string;
  expiresInSeconds: number;
}

/** Port for the saved-timeline editor and its exports. Browser transport: presentation/editor-api. */
export interface EditorApi {
  create(project: string, media: string, signal: AbortSignal): Promise<ApiResult<EditorTimeline>>;
  read(project: string, id: string, signal: AbortSignal): Promise<ApiResult<EditorTimeline>>;
  edit(
    project: string,
    id: string,
    operation: "trim" | "split",
    body: Record<string, string>,
    signal: AbortSignal,
  ): Promise<ApiResult<EditorTimeline>>;
  render(
    project: string,
    id: string,
    hash: string,
    requestId: string,
    signal: AbortSignal,
  ): Promise<ApiResult<EditorRender>>;
  job(project: string, id: string, signal: AbortSignal): Promise<ApiResult<EditorRender>>;
  cancel(project: string, id: string, signal: AbortSignal): Promise<ApiResult<EditorRender>>;
  download(project: string, id: string, signal: AbortSignal): Promise<ApiResult<EditorDownload>>;
}
