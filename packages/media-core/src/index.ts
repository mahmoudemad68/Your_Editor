/**
 * Infrastructure adapters for FFprobe and FFmpeg.
 * Only this package spawns FFprobe. The IMediaProbe contract lives in the domain
 * Media module so application code does not import this package for the type.
 * Domain code must not import this package.
 */
export const mediaCorePackageName = "@editagent/media-core" as const;

export {
  FFprobeExitError,
  FFprobeMediaProbe,
  buildFfprobeArgs,
  FFPROBE_SHOW_ENTRIES,
} from "./ffprobe-adapter.js";
export type {
  FFprobeAdapterOptions,
  EncodedStreamTiming,
  SpatialVideoTiming,
} from "./ffprobe-adapter.js";
export { mapFfprobeDocument } from "./ffprobe-json.js";

export * from "./ffmpeg-builder.js";
export * from "./ffmpeg-executor.js";
export * from "./ffmpeg-presets.js";
export * from "./ffmpeg-sandbox.js";
export * from "./picture-timing.js";
export * from "./ffmpeg-cuts.js";
export * from "./contact-sheet.js";
export {
  MAX_PACKET_LIST_BYTES,
  planFrameDecodes,
  type FrameDecode,
  type IndexedFrame,
} from "./frame-decodes.js";
export * from "./audio-mix.js";
export * from "./loudness-normalizer.js";
export * from "./soundtrack.js";
export * from "./ffmpeg-edit.js";
export * from "./audio-analyzer.js";
export * from "./audio-analysis-parsers.js";
