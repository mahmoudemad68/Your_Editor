/** Rendering ports contain no browser, queue, SQL or object-storage SDK types. */
import type { RenderProfile, SourceSnapshot } from "@editagent/domain";
import type { RenderInput } from "@editagent/composition";
export type {
  ComponentBinding,
  FixtureInput,
  RenderInput,
  TextFace,
  TextFaces,
  TimelineInput,
} from "@editagent/composition";
export interface RenderProgress {
  readonly renderedFrames: number;
  readonly encodedFrames: number;
  readonly totalFrames: number;
}
export interface RenderArtifact {
  readonly objectKey: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly renderVersion: string;
  readonly inputSha256: string;
  readonly validation?: import("@editagent/schemas").RenderValidationV1;
  /** Measured programme loudness of the published bytes; null when the output has no audio. */
  readonly loudness?: ProgrammeLoudness | null;
}
export interface ProgrammeLoudness {
  /** Null below 400 ms of sound, where integrated loudness is undefined. */
  readonly integratedLufs: number | null;
  readonly loudnessRangeLu: number;
  readonly truePeakDbtp: number;
}
export interface IRenderStrategy {
  discard(artifact: RenderArtifact): Promise<void>;
  render(
    input: RenderInput,
    projectId: string,
    jobId: string,
    signal: AbortSignal,
    progress: (value: RenderProgress) => void,
  ): Promise<RenderArtifact>;
}
/** A validated and stored render whose local file still exists. */
export interface FinishedRender {
  readonly jobId: string;
  readonly input: RenderInput;
  readonly artifact: RenderArtifact;
  readonly file: string;
}
export interface IFinishedRenders {
  /** May move the file away, before the renderer deletes its workspace. Never fails the render. */
  keep(render: FinishedRender): Promise<void>;
}

/** Private fixed-operation recipe. Public callers never supply paths or executable filters. */
export interface MediaEditInput {
  readonly schemaVersion: 1;
  readonly kind: "media-edit-v1";
  readonly renderVersion: string;
  readonly operation:
    "concat_clips" | "crop_video" | "resize_video" | "change_speed" | "normalize_audio";
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly sources: readonly SourceSnapshot[];
}
export type RendererWorkInput = RenderInput | MediaEditInput;
export interface StagedFile {
  readonly sha256: string;
  readonly byteSize: number;
  readonly name: string;
}
/** Private, verified staging metadata. Never accepted from a public render payload. */
export interface VerifiedAsset {
  readonly sourceId: string;
  readonly kind: SourceSnapshot["kind"];
  readonly durationUs: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly name: string;
  /**
   * Silent US-128 picture proxy of the same source, for preview renders only. Sound and caption
   * provenance always come from the original named above.
   */
  readonly proxy?: StagedFile;
}
/** A project font for the text of one render. Default fonts are part of the image instead. */
export interface VerifiedFont extends StagedFile {
  readonly fontId: string;
}
export interface ResolvedFont extends VerifiedFont {
  readonly objectKey: string;
}
export interface IRenderFonts {
  /** Finds validated fonts of the project. Nothing is downloaded, so the sizes can be checked. */
  resolve(projectId: string, fontIds: readonly string[]): Promise<ResolvedFont[]>;
  stage(fonts: readonly ResolvedFont[], work: string, signal: AbortSignal): Promise<void>;
}
export interface ResolvedAsset extends Omit<VerifiedAsset, "proxy"> {
  readonly objectKey: string;
  readonly proxy?: StagedFile & { readonly objectKey: string };
  /** Current validated source inspection, never a client-provided claim. */
  readonly audioPresent: boolean;
}
export interface IRenderAssetResolver {
  resolve(
    projectId: string,
    sources: readonly SourceSnapshot[],
    signal: AbortSignal,
    profile?: RenderProfile,
  ): Promise<ResolvedAsset[]>;
}
