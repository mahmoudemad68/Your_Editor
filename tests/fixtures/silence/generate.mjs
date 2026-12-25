/** Assembles the US-225 silence fixture from the committed CC0 speech sample. Nothing is downloaded. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export const silenceFixture = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "manifest.json"), "utf8"),
);

const seconds = (us) => String(us / 1_000_000);

/** Speech, silence, speech, silence, speech over a moving test pattern. */
export function makeSilenceFixture(output) {
  const { speech, speechUs, gapsUs, frameRate, durationUs } = silenceFixture;
  const audio = path.join(import.meta.dirname, speech.file);
  assert.equal(createHash("sha256").update(readFileSync(audio)).digest("hex"), speech.sha256);
  // `apad` writes exact zeros, so the analyzer measures the gap and not a recorded pause.
  const pieces = speechUs.map(([from, to], index) => {
    const gap = gapsUs[index];
    const pad = gap ? `,apad=pad_dur=${seconds(gap[1] - gap[0])}` : "";
    return `[1:a]atrim=${seconds(from)}:${seconds(to)},asetpts=PTS-STARTPTS${pad}[p${index}]`;
  });
  const labels = speechUs.map((_, index) => `[p${index}]`).join("");
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=320x180:rate=${frameRate}:duration=${seconds(durationUs)}`,
      "-i",
      audio,
      "-filter_complex",
      `${pieces.join(";")};${labels}concat=n=${speechUs.length}:v=0:a=1[a]`,
      "-map",
      "0:v:0",
      "-map",
      "[a]",
      "-t",
      seconds(durationUs),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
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
    { timeout: 30_000, maxBuffer: 1_048_576 },
  );
}

if (import.meta.filename === path.resolve(process.argv[1] ?? ""))
  makeSilenceFixture(process.argv[2]);
