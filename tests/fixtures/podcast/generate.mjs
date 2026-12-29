/** Assembles the US-321 podcast fixture from a committed, licensed recording. Nothing is downloaded. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (file) => JSON.parse(readFileSync(path.join(import.meta.dirname, file), "utf8"));
export const podcastFixture = read("manifest.json");
export const reelCassette = read("reel-45s.cassette.json");

/** The recording under a dark cover with its waveform. No pixel is as bright as a caption. */
export function makePodcastFixture(output) {
  const { speech, width, height, frameRate, durationUs } = podcastFixture;
  const audio = path.join(import.meta.dirname, speech.file);
  assert.equal(createHash("sha256").update(readFileSync(audio)).digest("hex"), speech.sha256);
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=color=0x18202c:size=${width}x${height}:rate=${frameRate}`,
      "-i",
      audio,
      "-filter_complex",
      `[1:a]showwaves=size=${width}x${height / 4}:rate=${frameRate}:mode=cline:colors=0x3a6ea5[w];` +
        "[0:v][w]overlay=y=(H-h)/2:shortest=1[v]",
      "-map",
      "[v]",
      "-map",
      "1:a",
      "-t",
      String(durationUs / 1_000_000),
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-map_metadata",
      "-1",
      "-movflags",
      "+faststart",
      output,
    ],
    { timeout: 120_000, maxBuffer: 1_048_576 },
  );
}

if (import.meta.filename === path.resolve(process.argv[1] ?? ""))
  makePodcastFixture(process.argv[2]);
