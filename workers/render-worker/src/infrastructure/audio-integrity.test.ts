import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildCutRenderArgs, buildDerivativePreset, FfmpegExecutor } from "@editagent/media-core";
import { validateOutput } from "./probe-output.js";
import { expectedTimelineAudio } from "./audio-contract.js";
import { timelineFixture } from "./timeline-mapping.test.js";
import type { FixtureInput, TimelineInput, VerifiedAsset } from "../application/ports.js";
import type { RenderOutputFailure } from "@editagent/domain";
import { RenderOutputError } from "../application/render-output-error.js";
import { renderFfmpegCut } from "./ffmpeg-render.js";
import { assertLoudness, timelineSourcesAudible } from "./output-loudness.js";

const refused = (code: RenderOutputFailure) => (error: unknown) =>
  error instanceof RenderOutputError && error.code === code;
const makeMedia = (...args: string[]) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { timeout: 30000 });

test("audio expectation comes from used trusted assets; callers cannot omit timeline audio validation", async () => {
  const input = timelineFixture(),
    id = input.props.timeline.sources[0]!.id;
  assert.equal(expectedTimelineAudio(input, new Set([id])), true);
  assert.equal(expectedTimelineAudio(input, new Set(["unused"])), false);
  assert.equal(expectedTimelineAudio(input, new Set()), false);
  await assert.rejects(validateOutput("/not-read", input), /authoritative audio contract/);
});

test(
  "real MP4 validation rejects truncated, missing and displaced audio before publication",
  { timeout: 60000 },
  async () => {
    const work = await mkdtemp(path.join(tmpdir(), "render-audio-validation-"));
    const ffmpeg = (args: string[]) =>
      execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { timeout: 15000 });
    const input: FixtureInput = {
      schemaVersion: 1,
      renderVersion: "a".repeat(64),
      compositionId: "FixtureV1",
      correlationId: "qa53-audio",
      width: 64,
      height: 64,
      frameRate: { numerator: 25, denominator: 1 },
      durationInFrames: 45,
      props: { title: "test", background: "#000000" },
    };
    try {
      const source = path.join(work, "source.mp4"),
        good = path.join(work, "good.mp4");
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=64x64:r=25:d=4",
        "-f",
        "lavfi",
        "-i",
        "sine=r=48000:d=4",
        "-c:v",
        "libx264",
        "-threads",
        "1",
        "-bf",
        "3",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        source,
      ]);
      const clip = (a: number, b: number, from: number) => ({
        path: source,
        sourceStartUs: BigInt(a) * 40000n,
        sourceEndUs: BigInt(b) * 40000n,
        fromFrame: from,
        frames: b - a,
        hasAudio: true,
      });
      await new FfmpegExecutor().execute(
        buildCutRenderArgs({
          width: 64,
          height: 64,
          frameRate: input.frameRate,
          totalFrames: 45,
          background: "#000000",
          output: good,
          segments: [
            clip(10, 30, 0),
            { fromFrame: 20, frames: 5, hasAudio: false },
            clip(50, 62, 25),
            clip(10, 15, 37),
            { fromFrame: 42, frames: 3, hasAudio: false },
          ],
        }),
        { timeoutMs: 15000 },
      );
      const validated = await validateOutput(good, input, undefined, true);
      assert.equal(validated.decodedFrames, 45);
      assert.equal(validated.durationUs, "1800000");
      assert.ok(
        BigInt(validated.decodedAudioSamples) >= 86400n &&
          BigInt(validated.decodedAudioSamples) <= 87423n,
      );
      const truncated = path.join(work, "truncated.mp4");
      ffmpeg([
        "-i",
        good,
        "-f",
        "lavfi",
        "-i",
        "sine=r=48000:d=0.6",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-ac",
        "2",
        truncated,
      ]);
      await assert.rejects(validateOutput(truncated, input, undefined, true), /audio duration/);
      const missing = path.join(work, "missing.mp4");
      ffmpeg(["-i", good, "-map", "0:v:0", "-c:v", "copy", "-an", missing]);
      await assert.rejects(validateOutput(missing, input, undefined, true), /audio presence/);
      const displaced = path.join(work, "displaced.mp4");
      ffmpeg([
        "-i",
        good,
        "-itsoffset",
        "0.08",
        "-i",
        good,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c",
        "copy",
        displaced,
      ]);
      await assert.rejects(validateOutput(displaced, input, undefined, true), /audio stream clock/);
      const excess = path.join(work, "excess.mp4");
      ffmpeg([
        "-i",
        good,
        "-f",
        "lavfi",
        "-i",
        "sine=r=48000:d=1.88",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-ac",
        "2",
        excess,
      ]);
      await assert.rejects(validateOutput(excess, input, undefined, true), /audio duration/);
      await assert.rejects(validateOutput(good, input, undefined, false), /audio presence/);
      await validateOutput(missing, input, undefined, false);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test(
  "both profiles render the same timeline, and every broken output is refused with its reason",
  { timeout: 120000 },
  async () => {
    const work = await mkdtemp(path.join(tmpdir(), "render-profiles-"));
    const signal = new AbortController().signal;
    const at = (name: string) => path.join(work, name);
    try {
      makeMedia(
        ...["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=3"],
        ...["-f", "lavfi", "-i", "sine=r=48000:d=3"],
        ...["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac"],
        at("source.mp4"),
      );
      await new FfmpegExecutor().execute(
        buildDerivativePreset(at("source.mp4"), at("proxy.mp4"), {
          variant: "proxy",
          parameters: { sourceDurationUs: "3000000" },
        }),
        { timeoutMs: 30000 },
      );
      const base = timelineFixture(),
        sourceId = base.props.timeline.sources[0]!.id;
      base.props.timeline.composition = {
        ...base.props.timeline.composition,
        width: 1280,
        height: 720,
      };
      const original: VerifiedAsset = {
        sourceId,
        kind: "video",
        durationUs: "3000000",
        sha256: "a".repeat(64),
        byteSize: 1,
        name: "source.mp4",
      };
      const proxy = { sha256: "b".repeat(64), byteSize: 1, name: "proxy.mp4" };
      const audible = (input: TimelineInput, name = "source.mp4") =>
        timelineSourcesAudible(input, [{ sourceId, name }], new Set([sourceId]), work, signal);
      const check = (name: string, input: TimelineInput) =>
        validateOutput(at(name), input, signal, true, undefined, () => audible(input));
      const measured = {} as Record<"preview" | "final", Awaited<ReturnType<typeof check>>>;
      for (const [profile, asset] of [
        ["preview", { ...original, proxy }],
        ["final", original],
      ] as const) {
        const input = { ...base, profile };
        await renderFfmpegCut(input, [asset], work, signal, () => undefined);
        makeMedia(
          "-i",
          at("output.mp4"),
          "-c",
          "copy",
          "-movie_timescale",
          "48000",
          at(`${profile}.mp4`),
        );
        measured[profile] = await check("output.mp4", input);
      }
      const { preview, final } = measured;
      assert.deepEqual([preview.width, preview.height], [960, 540]);
      assert.deepEqual([final.width, final.height], [1280, 720]);
      assert.equal(preview.decodedFrames, 60);
      assert.equal(preview.durationUs, final.durationUs);
      // Preview sound comes from the original, not from the silent proxy.
      assert.ok(final.loudness!.truePeakDbtp > -30);
      assert.ok(Math.abs(preview.loudness!.integratedLufs - final.loudness!.integratedLufs) <= 0.2);

      const finalInput: TimelineInput = { ...base, profile: "final" };
      const composition = (change: object): TimelineInput => {
        const input = structuredClone(finalInput);
        Object.assign(input.props.timeline.composition, change);
        return input;
      };
      await assert.rejects(
        check("preview.mp4", finalInput),
        refused("render_output_resolution_invalid"),
      );
      await assert.rejects(
        check("final.mp4", composition({ durationUs: "2100000" })),
        refused("render_output_duration_invalid"),
      );
      await assert.rejects(
        check("final.mp4", composition({ frameRate: { numerator: "25", denominator: "1" } })),
        refused("render_output_frame_rate_invalid"),
      );
      makeMedia("-i", at("final.mp4"), "-c", "copy", at("wrong.mkv"));
      makeMedia("-i", at("final.mp4"), "-an", "-c", "copy", at("no-audio.mp4"));
      makeMedia("-i", at("final.mp4"), "-vn", "-c", "copy", at("no-video.mp4"));
      await writeFile(at("garbage.mp4"), "not a movie");
      await writeFile(at("empty.mp4"), "");
      for (const [name, code] of [
        ["wrong.mkv", "render_output_container_invalid"],
        ["garbage.mp4", "render_output_container_invalid"],
        ["empty.mp4", "render_output_size_invalid"],
        ["no-audio.mp4", "render_output_streams_invalid"],
        ["no-video.mp4", "render_output_streams_invalid"],
      ] as const)
        await assert.rejects(check(name, finalInput), refused(code), name);

      // Right duration and streams, but the sound is gone.
      makeMedia(
        ...["-i", at("final.mp4"), "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"],
        ...["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-af", "atrim=end_sample=96000"],
        ...["-c:a", "aac", "-movie_timescale", "48000", at("silent.mp4")],
      );
      await assert.rejects(
        check("silent.mp4", finalInput),
        refused("render_output_loudness_invalid"),
      );
      // The same silence is correct when the timeline mutes the clip or the source is silent.
      const muted = structuredClone(finalInput);
      for (const clip of muted.props.timeline.tracks[0]!.clips) clip.volumeDb = -60;
      assert.equal((await check("silent.mp4", muted)).loudness!.truePeakDbtp <= -70, true);
      assert.equal(await audible(finalInput, "silent.mp4"), false);
      await assert.rejects(
        assertLoudness(
          { integratedLufs: 0.1, loudnessRangeLu: 1, truePeakDbtp: 3 },
          async () => true,
        ),
        refused("render_output_loudness_invalid"),
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

test(
  "issue 54: an unfinished last AAC packet is allowed, a whole extra packet or a short track is not",
  { timeout: 60000 },
  async () => {
    const work = await mkdtemp(path.join(tmpdir(), "render-aac-tail-"));
    try {
      for (const [frames, extra, valid] of [
        [50, 880, true],
        [75, 816, true],
        [50, 1023, true],
        [50, 1024, false],
        [50, -2, false],
      ] as const) {
        const file = path.join(work, `${frames}-${extra}.mp4`);
        makeMedia(
          ...["-f", "lavfi", "-i", `color=black:s=64x64:r=30,trim=end_frame=${frames}`],
          ...["-f", "lavfi"],
          ...["-i", "sine=r=48000", "-map", "0:v", "-map", "1:a"],
          ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-video_track_timescale", "30"],
          ...["-af", `atrim=end_sample=${frames * 1600 + extra}`, "-c:a", "aac", "-ac", "2"],
          ...["-movie_timescale", "48000", file],
        );
        const input: FixtureInput = {
          schemaVersion: 1,
          renderVersion: "a".repeat(64),
          compositionId: "FixtureV1",
          correlationId: "issue-54",
          width: 64,
          height: 64,
          frameRate: { numerator: 30, denominator: 1 },
          durationInFrames: frames,
          props: { title: "test", background: "#000000" },
        };
        const result = validateOutput(file, input, undefined, true);
        if (valid) assert.equal((await result).decodedFrames, frames);
        else await assert.rejects(result, refused("render_output_duration_invalid"));
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);
