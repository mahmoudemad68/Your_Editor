import path from "node:path";
import { frameTime } from "@editagent/domain";
import {
  FFprobeMediaProbe,
  FfmpegExecutor,
  MAX_CUT_DECODERS,
  buildCutRenderArgs,
  type CutSegment,
} from "@editagent/media-core";
import type { TimelineInput, VerifiedAsset, RenderProgress } from "../application/ports.js";
import { mapTimeline } from "../application/timeline-mapping.js";
import { renderEngine, UnsupportedRenderFeatureError } from "../application/strategy-selection.js";
import { renderAudioMix } from "./audio-mix.js";
import { outputTiming, profileEncoder } from "../application/render-profile.js";

/** Runs only inside the credential-free, constrained executor, never the coordinator. */
export async function renderFfmpegCut(
  input: TimelineInput,
  assets: readonly VerifiedAsset[],
  work: string,
  signal: AbortSignal,
  progress: (p: RenderProgress) => void,
) {
  const clips = input.props.timeline.tracks.flatMap((track) => track.clips);
  for (const feature of ["reframe", "zoom"] as const)
    if (clips.some((clip) => clip.effects.some((effect) => effect.kind === feature)))
      throw new UnsupportedRenderFeatureError(feature);
  if (renderEngine(input) !== "ffmpeg") throw new Error("Unsupported FFmpeg timeline.");
  const plan = mapTimeline(input),
    timing = plan.timing;
  const rate = {
    numerator: BigInt(timing.frameRate.numerator),
    denominator: BigInt(timing.frameRate.denominator),
  };
  const metadata = new Map<string, boolean>();
  for (const asset of assets) {
    const inspect = (name: string) =>
      new FFprobeMediaProbe({ timeoutMs: 10000 }).inspect({
        filePath: path.join(work, name),
        signal,
      });
    const p = await inspect(asset.name);
    const picture = asset.proxy ? await inspect(asset.proxy.name) : p;
    if (!picture.videoCodec || picture.duration === null || p.duration === null)
      throw new Error("Missing cut video stream.");
    metadata.set(asset.sourceId, p.audioCodec !== null);
  }
  // Up to one decoder per clip, each segment brings and ramps its own sound, unless the levels of
  // the whole soundtrack have to change.
  const mixed =
    plan.clips.length > MAX_CUT_DECODERS ||
    plan.audioMixV1 !== undefined ||
    input.loudness !== undefined;
  const audioMix = mixed
    ? await renderAudioMix(
        plan,
        assets,
        new Set([...metadata].flatMap(([sourceId, audible]) => (audible ? [sourceId] : []))),
        work,
        signal,
        input.loudness,
      )
    : null;
  const segments: CutSegment[] = [];
  let cursor = 0;
  for (const m of plan.clips) {
    if (m.from > cursor)
      segments.push({ fromFrame: cursor, frames: m.from - cursor, hasAudio: false });
    const asset = assets.find((a) => a.sourceId === m.clip.sourceId);
    if (!asset) throw new Error("Missing cut source.");
    const startUs =
      BigInt(m.clip.inPoint) + frameTime(BigInt(m.from), rate) - BigInt(m.clip.timelineStartUs);
    const hasAudio = !mixed && metadata.get(asset.sourceId) === true;
    segments.push({
      path: path.join(work, asset.proxy?.name ?? asset.name),
      // A proxy has no sound; the original's audio keeps preview and final aligned.
      ...(asset.proxy && hasAudio ? { audioPath: path.join(work, asset.name) } : {}),
      fromFrame: m.from,
      frames: m.durationInFrames,
      sourceStartUs: startUs,
      sourceEndUs: BigInt(m.clip.outPoint),
      hasAudio,
    });
    cursor = m.from + m.durationInFrames;
  }
  if (cursor < timing.durationInFrames)
    segments.push({ fromFrame: cursor, frames: timing.durationInFrames - cursor, hasAudio: false });
  const args = buildCutRenderArgs({
    ...outputTiming(input),
    encoder: profileEncoder(input),
    totalFrames: timing.durationInFrames,
    segments,
    background: input.props.background,
    output: path.join(work, "output.mp4"),
    ...(audioMix === null ? {} : { audioMix: path.join(work, audioMix) }),
  });
  await new FfmpegExecutor(1).execute(args, {
    signal,
    timeoutMs: 600000,
    processGroup: "supervised",
    maxCaptureBytes: 1048576,
    onProgress: (p) => {
      const count = Math.min(timing.durationInFrames, p.frame);
      progress({
        renderedFrames: count,
        encodedFrames: count,
        totalFrames: timing.durationInFrames,
      });
    },
  });
}
