import { ASSET_FRAME_BYTES, buildSandboxFrameArgs } from "@editagent/media-core";
import { type AssetFrameCapture } from "../application/import-asset-pack.js";
import { MediaRejected } from "../application/validate-media.js";
import { type ValidationPolicy } from "../application/validation-policy.js";
import { runSandboxedFfmpeg, sniffMedia } from "./media-validator.js";

/** The frame in the middle of a clip, decoded in the US-127 sandbox like every hostile file. */
export class SandboxedFrameCapture implements AssetFrameCapture {
  constructor(
    private readonly policy: ValidationPolicy,
    private readonly ffmpeg: string,
  ) {}

  async capture(filePath: string, durationUs: bigint, signal: AbortSignal): Promise<Uint8Array> {
    const demuxer = await sniffMedia(filePath);
    // A picture track can end before the middle of its file. The first frame passed validation.
    for (const atUs of [durationUs / 2n, 0n]) {
      const pixels = await runSandboxedFfmpeg(
        buildSandboxFrameArgs(filePath, demuxer, atUs),
        { ffmpeg: this.ffmpeg, policy: this.policy, input: filePath, output: "-" },
        signal,
      );
      if (pixels.length === ASSET_FRAME_BYTES) return pixels;
    }
    throw new MediaRejected("decode_validation_failed");
  }
}
