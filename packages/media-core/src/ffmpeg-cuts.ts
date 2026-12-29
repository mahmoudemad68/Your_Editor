import {
  boundedNumber,
  localMediaPath,
  secondsFromUs,
  validateFilterGraph,
} from "./ffmpeg-builder.js";

export interface CutSegment {
  readonly path?: string;
  /** Sound source when it differs from `path`, e.g. a silent proxy with the original's audio. */
  readonly audioPath?: string;
  readonly fromFrame: number;
  readonly frames: number;
  readonly sourceStartUs?: bigint;
  readonly sourceEndUs?: bigint;
  readonly hasAudio: boolean;
}
/** Decoders of one command. More clips than this share decoders, see `decoderRuns`. */
export const MAX_CUT_DECODERS = 8;
export const MAX_CUT_CLIPS = 1000;
export interface CutRenderRecipe {
  readonly segments: readonly CutSegment[];
  readonly width: number;
  readonly height: number;
  readonly frameRate: { readonly numerator: number; readonly denominator: number };
  readonly totalFrames: number;
  readonly background: string;
  readonly output: string;
  readonly encoder?: CutEncoder;
  /** Finished soundtrack from `writeAudioMix`, instead of sound from the segments. */
  readonly audioMix?: string;
}
/** Closed x264 settings chosen by the render worker's profile table. */
export interface CutEncoder {
  readonly preset: "superfast" | "veryfast" | "fast";
  readonly crf: number;
  readonly maxRateKbps?: number;
}
/** Neighbouring segments that move forward through the same file. One decoder can serve each run
 * and drop the frames between its segments. */
function decoderRuns(segments: readonly CutSegment[]): readonly (readonly CutSegment[])[] {
  const runs: CutSegment[][] = [];
  for (const s of segments) {
    const last = runs.at(-1)?.at(-1);
    if (
      last?.path !== undefined &&
      last.path === s.path &&
      last.sourceEndUs !== undefined &&
      s.sourceStartUs !== undefined &&
      s.sourceStartUs >= last.sourceEndUs
    )
      runs.at(-1)!.push(s);
    else runs.push([s]);
  }
  return runs;
}
/** Groups keep FFmpeg's expression tree shallow. Frame numbers are relative to the run. */
function keptFrames(ranges: readonly (readonly [bigint, bigint])[]): string {
  const groups: string[] = [];
  for (let i = 0; i < ranges.length; i += 32)
    groups.push(
      `(${ranges
        .slice(i, i + 32)
        .map(([start, end]) => `between(n,${start},${end - 1n})`)
        .join("+")})`,
    );
  return `select='${groups.join("+")}'`;
}
/** Fixed trusted recipe, not a public filter-string or filesystem capability. */
export function buildCutRenderArgs(r: CutRenderRecipe): readonly string[] {
  const width = boundedNumber(r.width, 2, 4096, true),
    height = boundedNumber(r.height, 2, 4096, true);
  const n = boundedNumber(r.frameRate.numerator, 1, 60000, true),
    d = boundedNumber(r.frameRate.denominator, 1, 1001, true);
  if (
    width % 2 ||
    height % 2 ||
    width * height > 8294400 ||
    n / d < 1 ||
    n / d > 60 ||
    !/^#[0-9a-fA-F]{6}$/.test(r.background)
  )
    throw new Error("Invalid cut rendering configuration.");
  boundedNumber(r.totalFrames, 1, 108000, true);
  if (BigInt(r.totalFrames) * 1000000n * BigInt(d) > 1800000000n * BigInt(n))
    throw new Error("Cut duration budget exceeded.");
  if (r.segments.length < 1 || r.segments.length > MAX_CUT_CLIPS + 17)
    throw new Error("Cut segment budget exceeded.");
  // Each media segment owns a demuxer/decoder, including repeated/backward
  // references. Multiple atrim branches on one input pad share consumption and
  // may reach EOF while another branch still needs earlier samples.
  // Past the decoder budget, segments that only move forward share one, and
  // the sound, which would need those branches, comes finished from the mix.
  const shared = r.segments.filter((s) => s.path !== undefined).length > MAX_CUT_DECODERS,
    pieces = shared ? decoderRuns(r.segments) : r.segments.map((s) => [s]),
    media = pieces.flatMap((p) => (p[0]!.path === undefined ? [] : [p[0]!]));
  if (media.length > MAX_CUT_DECODERS) throw new Error("Cut input budget exceeded.");
  if (pieces.length > 17) throw new Error("Cut segment budget exceeded.");
  if ((shared || r.audioMix !== undefined) && r.segments.some((s) => s.hasAudio))
    throw new Error("Segments of this cut take their sound from the mix.");
  if (r.segments.some((s) => s.audioPath !== undefined && (!s.path || !s.hasAudio)))
    throw new Error("Invalid cut audio source.");
  const inputs = media.flatMap((s) => [
    localMediaPath(s.path!),
    ...(s.audioPath === undefined ? [] : [localMediaPath(s.audioPath)]),
  ]);
  const encoder = r.encoder ?? { preset: "veryfast", crf: 23 };
  if (!["superfast", "veryfast", "fast"].includes(encoder.preset))
    throw new Error("Invalid cut encoder preset.");
  const crf = boundedNumber(encoder.crf, 16, 32, true);
  const rateLimit =
    encoder.maxRateKbps === undefined
      ? []
      : [
          "-maxrate",
          `${boundedNumber(encoder.maxRateKbps, 500, 20000, true)}k`,
          "-bufsize",
          `${encoder.maxRateKbps * 2}k`,
        ];
  const mix = r.audioMix === undefined ? undefined : localMediaPath(r.audioMix),
    audio = r.segments.some((s) => s.hasAudio),
    color = `0x${r.background.slice(1)}`,
    fps = `${n}/${d}`;
  const args = [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-loglevel",
    "error",
    "-threads",
    "2",
    "-filter_threads",
    "1",
    "-filter_complex_threads",
    "1",
    "-progress",
    "pipe:3",
    "-nostats",
  ];
  for (const [file, format] of [
    ...inputs.map((file) => [file, "mov,matroska"] as const),
    ...(mix === undefined ? [] : [[mix, "wav"] as const]),
  ])
    args.push(
      "-protocol_whitelist",
      "file",
      "-format_whitelist",
      format,
      "-max_alloc",
      "67108864",
      "-probesize",
      "5242880",
      "-analyzeduration",
      "5000000",
      "-i",
      file,
    );
  const graph: string[] = [];
  const sampleAt = (frame: number) =>
    (BigInt(frame) * 48000n * BigInt(d) + BigInt(Math.floor(n / 2))) / BigInt(n);
  let cursor = 0;
  let nextInput = 0;
  const sourceFrames = (s: CutSegment): readonly [bigint, bigint] => {
    if (
      s.sourceStartUs === undefined ||
      s.sourceEndUs === undefined ||
      s.sourceStartUs < 0n ||
      s.sourceEndUs <= s.sourceStartUs ||
      s.sourceEndUs > 1800000000n
    )
      throw new Error("Invalid cut source range.");
    const startFrame = (s.sourceStartUs * BigInt(n) + 500000n * BigInt(d)) / (1000000n * BigInt(d));
    const endFrame = (s.sourceEndUs * BigInt(n) + 500000n * BigInt(d)) / (1000000n * BigInt(d));
    if (endFrame - startFrame !== BigInt(s.frames))
      throw new Error("Cut source frame count mismatch.");
    return [startFrame, endFrame];
  };
  pieces.forEach((piece, index) => {
    const start = cursor;
    for (const s of piece) {
      boundedNumber(s.frames, 1, r.totalFrames, true);
      if (s.fromFrame !== cursor) throw new Error("Non-contiguous cut plan.");
      cursor += s.frames;
    }
    if (piece.length > 1) {
      const ranges = piece.map(sourceFrames),
        first = ranges[0]![0],
        span = ranges.at(-1)![1] - first,
        spanUs = (span * 1000000n * BigInt(d) + BigInt(n - 1)) / BigInt(n);
      graph.push(
        `[${nextInput++}:v:0]fps=fps=${fps}:start_time=0:round=near,trim=start_frame=${first}:end_frame=${first + span},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${secondsFromUs(spanUs)},trim=end_frame=${span},${keptFrames(ranges.map(([a, b]) => [a - first, b - first]))},scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${color},setsar=1,settb=expr=${d}/${n},setpts=N,trim=end_frame=${cursor - start}[v${index}]`,
      );
      return;
    }
    const s = piece[0]!;
    const durationUs = (BigInt(s.frames) * 1000000n * BigInt(d) + BigInt(n - 1)) / BigInt(n);
    const duration = secondsFromUs(durationUs),
      samples = sampleAt(cursor) - sampleAt(s.fromFrame);
    const input = s.path ? nextInput++ : -1;
    const audioInput = s.audioPath === undefined ? input : nextInput++;
    let sourceStartSample = 0n,
      sourceEndSample = 0n;
    if (input >= 0) {
      const [startFrame, endFrame] = sourceFrames(s);
      sourceStartSample = sampleAt(Number(startFrame));
      sourceEndSample = sampleAt(Number(endFrame));
      graph.push(
        `[${input}:v:0]fps=fps=${fps}:start_time=0:round=near,trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${color},setsar=1,tpad=stop_mode=clone:stop_duration=${duration},trim=end_frame=${s.frames},settb=expr=${d}/${n},setpts=N[v${index}]`,
      );
    } else {
      if (s.hasAudio) throw new Error("A gap cannot reference audio.");
      graph.push(
        `color=c=${color}:s=${width}x${height}:r=${fps}:d=${duration},trim=end_frame=${s.frames},settb=expr=${d}/${n},setpts=N[v${index}]`,
      );
    }
    if (audio) {
      // Sample-count fades preserve the join ramps without acrossfade's
      // short-input EOF buffering race. No overlap: joins retain every sample.
      const ramp = samples < 480n ? samples / 2n : 240n;
      const fades =
        (index > 0 ? `,afade=t=in:ss=0:ns=${ramp}:curve=tri` : "") +
        (index < pieces.length - 1 ? `,afade=t=out:ss=${samples - ramp}:ns=${ramp}:curve=tri` : "");
      // Silence has finite sample-count EOF even though its producer is not
      // duration-limited. A rounded duration can underfill cumulative boundaries.
      graph.push(
        input >= 0 && s.hasAudio
          ? `[${audioInput}:a:0]aresample=async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=start_sample=${sourceStartSample}:end_sample=${sourceEndSample},asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,apad,atrim=end_sample=${samples},asetpts=N/SR/TB${fades}[a${index}]`
          : `anullsrc=r=48000:cl=stereo,atrim=end_sample=${samples},asetpts=N/SR/TB${fades}[a${index}]`,
      );
    }
  });
  if (cursor !== r.totalFrames) throw new Error("Cut plan duration mismatch.");
  graph.push(
    pieces.map((_, i) => `[v${i}]`).join("") +
      `concat=n=${pieces.length}:v=1:a=0,settb=expr=${d}/${n},setpts=N[vout]`,
  );
  if (audio) {
    graph.push(
      pieces.map((_, i) => `[a${i}]`).join("") +
        `concat=n=${pieces.length}:v=0:a=1,asettb=1/48000,asetpts=N/SR/TB[aout]`,
    );
  }
  if (mix !== undefined)
    graph.push(
      `[${nextInput}:a:0]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=end_sample=${sampleAt(cursor)},asetpts=N/SR/TB[aout]`,
    );
  const filters = graph.join(";");
  validateFilterGraph(filters, true);
  args.push("-filter_complex", filters, "-map", "[vout]");
  if (audio || mix !== undefined)
    args.push("-map", "[aout]", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k");
  else args.push("-an");
  args.push(
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-sn",
    "-dn",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    encoder.preset,
    "-crf",
    String(crf),
    ...rateLimit,
    "-threads",
    "2",
    "-r",
    fps,
    "-fps_mode",
    "cfr",
    "-video_track_timescale",
    String(n),
    "-movie_timescale",
    "48000",
    "-movflags",
    "+faststart",
    "-fs",
    "1073741824",
    "-f",
    "mp4",
    localMediaPath(r.output),
  );
  return Object.freeze(args);
}
