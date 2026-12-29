/** The US-225 fixture says what it contains: the E2E test trusts its manifest. No service is needed. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { makeSilenceFixture, silenceFixture } from "../fixtures/silence/generate.mjs";

test("the generated silence fixture has its declared length, frames and silences", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "silence-fixture-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, silenceFixture.file);
  makeSilenceFixture(file);
  const { streams, format } = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file], {
      encoding: "utf8",
    }),
  );
  const video = streams.find((s) => s.codec_type === "video"),
    { durationUs, frameRate, gapsUs, speechUs } = silenceFixture;
  assert.equal(Math.round(Number(format.duration) * 1e6), durationUs);
  assert.equal(video.avg_frame_rate, `${frameRate}/1`);
  assert.equal(Number(video.nb_frames), (durationUs * frameRate) / 1e6);
  const sum = (ranges) => ranges.reduce((total, [from, to]) => total + to - from, 0);
  assert.equal(sum(speechUs) + sum(gapsUs), durationUs);
  // The threshold and minimum length of the production analyzer (us204-v1).
  const { stderr } = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-vn", "-af", "silencedetect=n=-60dB:d=0.2", "-f", "null", "-"],
    { encoding: "utf8", timeout: 30_000 },
  );
  const times = (name) =>
    [...stderr.matchAll(new RegExp(`silence_${name}: ([0-9.]+)`, "g"))].map((m) => Number(m[1]));
  const starts = times("start"),
    ends = times("end");
  assert.equal(starts.length, gapsUs.length, stderr);
  gapsUs.forEach(([from, to], index) => {
    assert.ok(Math.abs(starts[index] - from / 1e6) < 0.03, `gap ${index} starts late or early`);
    // A silence that reaches the end of the file may be closed there or not at all.
    assert.ok(Math.abs((ends[index] ?? durationUs / 1e6) - to / 1e6) < 0.03, `gap ${index} end`);
  });
});
