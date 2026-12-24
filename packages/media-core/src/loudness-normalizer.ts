import { FfmpegExecutor } from "./ffmpeg-executor.js";
import {
  boundedNumber,
  buildFfmpegArgs,
  localMediaPath,
  loudnessFilter,
  validateFilterGraph,
  type LoudnessSettings,
} from "./ffmpeg-builder.js";
import { parseLoudnessSummary, type LoudnessSummary } from "./audio-analysis-parsers.js";
import { MIX_SAMPLE_RATE, type AudioMixOptions } from "./audio-mix.js";
import { parseLoudnessMeasurement } from "./ffmpeg-edit.js";

/** A programme at or below this loudness has nothing to bring to a target; its level stays. */
export const QUIET_PROGRAMME_LUFS = -60;
/** BS.1770 integrated loudness needs one whole 400 ms block. */
const GATING_BLOCK_SAMPLES = 19200;
/** loudnorm limits true peaks only when it sees more than its 3-second window. */
const DYNAMIC_SAMPLES = 4 * MIX_SAMPLE_RATE;
/** The mix is limited this far below the requested ceiling, because AAC coding adds peaks. */
const ENCODER_HEADROOM_DB = 1;
const MAX_PASSES = 4;
/** Aim closer than the tolerance, which also has to hold after encoding. */
const GOAL_LU = 0.4;
const PEAK_SLACK_DB = 0.3;
/** loudnorm keeps one gain for the whole programme only if this range covers the measured one. */
const LOUDNESS_RANGE = 20;
const LOUDEST_PROGRAMME_LUFS = -5;
/** ebur128 prints one line per 100 ms; 30 minutes stay far below this. */
const LOG_BYTES = 16777216;

export interface NormalizationRecipe {
  /** Stereo 48 kHz WAV with exactly `samples` samples per channel. */
  readonly input: string;
  /** Another path; becomes a 16-bit WAV of the same length. */
  readonly output: string;
  readonly samples: number;
  readonly integratedLufs: number;
  readonly toleranceLu: number;
  readonly maxTruePeakDbtp: number;
}
export function buildLoudnessPassArgs(
  r: Pick<NormalizationRecipe, "input" | "output" | "samples">,
  /** Without `measured` this is the measuring pass; null keeps the level. */
  settings: LoudnessSettings | null,
  /** Linear, applied before loudnorm in both passes. */
  gain = 1,
): readonly string[] {
  const samples = boundedNumber(r.samples, 1, 1800 * MIX_SAMPLE_RATE, true);
  // Added silence is below the gate of the measurement, so it does not change the loudness.
  const filters = [
    ...(gain === 1 ? [] : [`volume=${boundedNumber(gain, 0.001, 1).toFixed(4)}`]),
    ...(settings && samples < DYNAMIC_SAMPLES ? [`apad=whole_len=${DYNAMIC_SAMPLES}`] : []),
    ...(settings ? [loudnessFilter(settings)] : []),
    "aresample=48000",
    "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo",
    "apad",
    `atrim=end_sample=${samples}`,
  ];
  const measuring = settings !== null && settings.measured === undefined;
  const graph = (measuring ? filters.slice(0, -4) : filters).join(",");
  validateFilterGraph(graph);
  return Object.freeze([
    ...["-hide_banner", "-nostdin", "-y", "-loglevel", "info"],
    ...["-threads", "2", "-filter_threads", "1", "-protocol_whitelist", "file"],
    ...["-format_whitelist", "wav", "-f", "wav", "-i", localMediaPath(r.input)],
    ...["-map", "0:a:0", "-vn", "-map_metadata", "-1", "-af", graph],
    ...(measuring
      ? ["-f", "null", "-"]
      : ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", "-f", "wav", localMediaPath(r.output)]),
  ]);
}
/**
 * Two-pass loudnorm. The first pass measures the mix, the second gets the measured values back.
 * Where peaks have to be limited, loudnorm can end a few LU low, so the result is measured and the
 * second pass repeated with a corrected target. Returns the loudness of the written file; whether
 * it is good enough is decided on the encoded output, not here.
 */
export async function normalizeLoudness(
  r: NormalizationRecipe,
  options: AudioMixOptions,
): Promise<LoudnessSummary> {
  if (r.input === r.output) throw new Error("Normalization needs its own output file.");
  const goal = Math.min(GOAL_LU, boundedNumber(r.toleranceLu, 0.1, 5) / 2),
    ceiling = Math.max(-9, boundedNumber(r.maxTruePeakDbtp, -9, 0) - ENCODER_HEADROOM_DB);
  const run = async (args: readonly string[]) =>
    (await new FfmpegExecutor(1).execute(args, { ...options, maxCaptureBytes: LOG_BYTES })).stderr;
  const measure = async (path: string) =>
    parseLoudnessSummary(
      await run(
        buildFfmpegArgs({
          input: { path, format: "wav" },
          output: { format: "null", maps: ["0:a:0"], audioFilters: [{ kind: "ebur128" }] },
        }),
      ),
    );
  const programme = await measure(r.input);
  if (r.samples < GATING_BLOCK_SAMPLES || programme.integratedLufs <= QUIET_PROGRAMME_LUFS) {
    await run(buildLoudnessPassArgs(r, null));
    return programme;
  }
  // loudnorm accepts no measured value above 0 LUFS, which a float mix of loud clips can have.
  const gain = 10 ** (Math.min(0, LOUDEST_PROGRAMME_LUFS - programme.integratedLufs) / 20);
  let settings: LoudnessSettings = {
    targetLufs: boundedNumber(r.integratedLufs, -36, -5),
    truePeakDb: ceiling,
    loudnessRange: LOUDNESS_RANGE,
  };
  settings = {
    ...settings,
    measured: parseLoudnessMeasurement(await run(buildLoudnessPassArgs(r, settings, gain))),
  };
  for (let pass = 1; ; pass++) {
    await run(buildLoudnessPassArgs(r, settings, gain));
    const result = await measure(r.output),
      missing = r.integratedLufs - result.integratedLufs,
      over = result.truePeakDbtp - ceiling;
    if (pass === MAX_PASSES || (Math.abs(missing) <= goal && over <= PEAK_SLACK_DB)) return result;
    const adjust = (value: number, by: number, min: number, max: number) =>
      Math.max(min, Math.min(max, Math.round((value + by) * 100) / 100));
    settings = {
      ...settings,
      targetLufs: adjust(settings.targetLufs, missing, -36, -5),
      truePeakDb: adjust(settings.truePeakDb, -Math.max(0, over), -9, 0),
    };
  }
}
