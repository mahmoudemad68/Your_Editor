import { buildSandboxSampleArgs } from "@editagent/media-core";
import { MUSIC_LOOP_RATE, type MusicSampler } from "../application/music-loop.js";
import { type ValidationPolicy } from "../application/validation-policy.js";
import { runSandboxedFfmpeg, sniffMedia } from "./media-validator.js";

/** A short part of a track, decoded in the US-127 sandbox like every hostile file. */
export class SandboxedMusicSampler implements MusicSampler {
  constructor(
    private readonly policy: ValidationPolicy,
    private readonly ffmpeg: string,
  ) {}

  async sample(
    filePath: string,
    range: { readonly startUs: bigint; readonly lengthUs: bigint },
    signal: AbortSignal,
  ): Promise<Int16Array> {
    const bytes = await runSandboxedFfmpeg(
      buildSandboxSampleArgs(filePath, await sniffMedia(filePath), range, MUSIC_LOOP_RATE),
      { ffmpeg: this.ffmpeg, policy: this.policy, input: filePath, output: "-" },
      signal,
    );
    return Int16Array.from({ length: bytes.length >> 1 }, (_, n) => bytes.readInt16LE(2 * n));
  }
}
