import { readFile } from "node:fs/promises";
import { type AssetCategory, type AssetTechnical, type ProbeResult } from "@editagent/domain";
import { inspectIcon } from "../application/icon-svg.js";
import { type AssetFileValidator, AssetRejected } from "../application/import-asset-pack.js";
import { type ValidationPolicy } from "../application/validation-policy.js";
import { SandboxedMediaValidator } from "./media-validator.js";

const ICON_VALIDATOR = "icon-svg-v1";
const VIDEO_TYPES: Readonly<Record<string, string>> = {
  MP4: "video/mp4",
  MOV: "video/quicktime",
  WebM: "video/webm",
};

/** Audio and video go through the US-127 sandbox. Icons are read as text and never rendered. */
export class SandboxedAssetValidator implements AssetFileValidator {
  private readonly audio: SandboxedMediaValidator;
  private readonly video: SandboxedMediaValidator;

  constructor(policy: ValidationPolicy, ffmpeg: string, ffprobe: string) {
    this.audio = new SandboxedMediaValidator(policy, ffmpeg, ffprobe, "audio");
    this.video = new SandboxedMediaValidator(policy, ffmpeg, ffprobe, "video");
  }

  async validate(
    category: AssetCategory,
    filePath: string,
    signal: AbortSignal,
  ): Promise<{ technical: AssetTechnical; validator: string }> {
    switch (category) {
      case "music":
      case "sound_effect":
        return this.media(this.audio, filePath, signal, { MP4: "audio/mp4" });
      case "broll":
        return this.media(this.video, filePath, signal, VIDEO_TYPES);
      case "icon":
        return {
          technical: {
            mimeType: "image/svg+xml",
            durationUs: null,
            ...inspectIcon(await readFile(filePath, "utf8")),
            videoCodec: null,
            audioCodec: null,
            sampleRate: null,
            audioChannels: null,
          },
          validator: ICON_VALIDATOR,
        };
      default:
        throw new AssetRejected("unsupported_category");
    }
  }

  private async media(
    validator: SandboxedMediaValidator,
    filePath: string,
    signal: AbortSignal,
    types: Readonly<Record<string, string>>,
  ): Promise<{ technical: AssetTechnical; validator: string }> {
    const probe: ProbeResult = await validator.validate(filePath, signal);
    const mimeType = types[probe.container ?? ""];
    if (mimeType === undefined) throw new AssetRejected("unsupported_container");
    return {
      technical: {
        mimeType,
        durationUs: probe.duration,
        width: probe.displayWidth,
        height: probe.displayHeight,
        videoCodec: probe.videoCodec,
        audioCodec: probe.audioCodec,
        sampleRate: probe.sampleRate,
        audioChannels: probe.audioChannels,
      },
      validator: `media-${validator.policySignature}`,
    };
  }
}
