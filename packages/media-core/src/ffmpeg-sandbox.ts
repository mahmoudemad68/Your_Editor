import { localMediaPath, secondsFromUs } from "./ffmpeg-builder.js";
export function sandboxDecodeInput(demuxer: "mov" | "matroska"): string[] {
  if (demuxer !== "mov" && demuxer !== "matroska") throw new Error("Unsupported decode format.");
  const args = [
    "-cpucount",
    "2",
    "-protocol_whitelist",
    "file",
    "-format_whitelist",
    demuxer,
    "-threads",
    "2",
    "-max_alloc",
    "67108864",
    "-probesize",
    "5242880",
    "-analyzeduration",
    "5000000",
    "-f",
    demuxer,
  ];
  if (demuxer === "mov") args.push("-enable_drefs", "0", "-use_absolute_path", "0");
  return args;
}
const SANDBOX_VIDEO_ARGS = [
  "-frames:v",
  "30",
  "-vf",
  "scale=320:180:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=320:180:(ow-iw)/2:(oh-ih)/2",
  "-filter_threads",
  "1",
  "-c:v",
  "libx264",
  "-threads",
  "2",
  "-preset",
  "ultrafast",
  "-pix_fmt",
  "yuv420p",
];
/** Existing hostile-media decode recipe, run only inside the US-127 native sandbox. */
export function buildSandboxDecodeArgs(
  filePath: string,
  output: string,
  demuxer: "mov" | "matroska",
  content: "video" | "audio" = "video",
): readonly string[] {
  localMediaPath(filePath);
  localMediaPath(output);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-xerror",
    "-err_detect",
    "explode",
    ...sandboxDecodeInput(demuxer),
    "-i",
    filePath,
    ...(content === "audio" ? ["-map", "0:a", "-vn"] : ["-map", "0:v", "-map", "0:a?"]),
    "-sn",
    "-dn",
    "-t",
    "1",
    ...(content === "audio" ? [] : SANDBOX_VIDEO_ARGS),
    "-c:a",
    "aac",
    "-ac",
    "2",
    "-ar",
    "16000",
    "-b:a",
    "32k",
    "-f",
    "mp4",
    output,
  ];
}

/** Decoding starts this much earlier than the wanted sound, or at the start of the file. */
const SAMPLE_LEAD_US = 1_000_000n;
/** Writes a part of the sound to standard output as bare 16-bit stereo samples, so its reader needs no
 * decoder. The clock and the two channels are those of the mix, so a reader measures what a listener
 * gets. An AAC decoder gives too little sound for the first 20 ms after a seek, hence the lead. Run it
 * only inside the US-127 native sandbox. */
export function buildSandboxSampleArgs(
  filePath: string,
  demuxer: "mov" | "matroska",
  range: { readonly startUs: bigint; readonly lengthUs: bigint },
  sampleRate: number,
): readonly string[] {
  localMediaPath(filePath);
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000)
    throw new Error("Unsupported sample rate.");
  const seekUs = range.startUs > SAMPLE_LEAD_US ? range.startUs - SAMPLE_LEAD_US : 0n;
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-xerror",
    "-err_detect",
    "explode",
    ...sandboxDecodeInput(demuxer),
    // Even a seek to 0 loses the first sound.
    ...(seekUs ? ["-ss", secondsFromUs(seekUs)] : []),
    "-i",
    filePath,
    "-map",
    "0:a:0",
    "-vn",
    "-sn",
    "-dn",
    "-ss",
    secondsFromUs(range.startUs - seekUs),
    "-t",
    secondsFromUs(range.lengthUs),
    "-af",
    "aresample=async=1:first_pts=0",
    "-ac",
    "2",
    "-ar",
    String(sampleRate),
    "-c:a",
    "pcm_s16le",
    "-f",
    "s16le",
    "-",
  ];
}

/** The picture that the asset search compares (US-412). The CHECK of asset_frames has its size. */
export const ASSET_FRAME_SIDE = 224;
export const ASSET_FRAME_BYTES = ASSET_FRAME_SIDE * ASSET_FRAME_SIDE * 3;
/**
 * Writes one frame to standard output as bare RGB pixels, so its reader needs no decoder. Run it
 * only inside the US-127 native sandbox. The frame is stretched to a square, as the picture model
 * expects.
 */
export function buildSandboxFrameArgs(
  filePath: string,
  demuxer: "mov" | "matroska",
  atUs: bigint,
): readonly string[] {
  localMediaPath(filePath);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-xerror",
    "-err_detect",
    "explode",
    ...sandboxDecodeInput(demuxer),
    "-ss",
    secondsFromUs(atUs),
    "-i",
    filePath,
    "-map",
    "0:v:0",
    "-an",
    "-sn",
    "-dn",
    "-frames:v",
    "1",
    "-vf",
    `scale=${ASSET_FRAME_SIDE}:${ASSET_FRAME_SIDE}`,
    "-filter_threads",
    "1",
    "-c:v",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "-",
  ];
}
