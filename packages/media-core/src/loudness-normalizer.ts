import { rm } from "node:fs/promises";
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
import type { AudioMixOptions } from "./audio-mix.js";
import { parseLoudnessMeasurement } from "./ffmpeg-edit.js";
import { MIX_SAMPLE_RATE, MixFile } from "./mix-file.js";

/** A programme at or below this loudness has nothing to bring to a target; its level stays. */
export const QUIET_PROGRAMME_LUFS = -60;
/** The absolute gate of BS.1770: FFmpeg reports this value for silence. */
export const SILENT_PROGRAMME_LUFS = -70;
/** loudnorm accepts no measured value above 0 LUFS, which a float mix of loud clips can have. */
const LOUDEST_PROGRAMME_LUFS = -5;
/** BS.1770 integrated loudness needs one whole 400 ms block. */
const GATING_BLOCK_SAMPLES = 19200;
/** loudnorm limits true peaks only when it sees more than its 3-second window. */
const DYNAMIC_SAMPLES = 4 * MIX_SAMPLE_RATE;
/** The mix is first limited this far below the requested ceiling, because AAC coding adds peaks. */
const ENCODER_HEADROOM_DB = 1;
/** Distance that the encoded peak keeps from the ceiling: the final encoder has other settings. */
const PEAK_MARGIN_DB = 0.3;
const MAX_PASSES = 5;
/** Part of the tolerance that a pass may use. */
const GOAL_SHARE = 0.6;
const MIN_RESPONSE = 0.2;
/** loudnorm keeps one gain for the whole programme only if this range covers the measured one. */
const LOUDNESS_RANGE = 20;
/** ebur128 prints one line per 100 ms; 30 minutes stay far below this. */
const LOG_BYTES = 16777216;

export interface LoudnessGoal {
  readonly integratedLufs: number;
  readonly toleranceLu: number;
  readonly maxTruePeakDbtp: number;
}
export interface NormalizationRecipe extends LoudnessGoal {
  /** A float mix with exactly `samples` samples per channel. Its level can change. */
  readonly input: string;
  /** Another path; becomes a 16-bit WAV of the same length. */
  readonly output: string;
  readonly samples: number;
  /** A sound that is leveled again later needs no correction: false writes it only once. */
  readonly corrected?: boolean;
  /** Sound at or below this loudness is left alone. Default `QUIET_PROGRAMME_LUFS`. */
  readonly quietLufs?: number;
}
export function buildLoudnessPassArgs(
  r: Pick<NormalizationRecipe, "input" | "output" | "samples">,
  /** Without `measured` this is the measuring pass; null keeps the level. */
  settings: LoudnessSettings | null,
): readonly string[] {
  const samples = boundedNumber(r.samples, 1, 1800 * MIX_SAMPLE_RATE, true);
  // Added silence is below the gate of the measurement, so it does not change the loudness.
  const filters = [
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
    ...inputArgs(r.input),
    ...["-af", graph],
    ...(measuring
      ? ["-f", "null", "-"]
      : ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", "-f", "wav", localMediaPath(r.output)]),
  ]);
}
const inputArgs = (path: string) => [
  ...["-hide_banner", "-nostdin", "-y", "-loglevel", "info"],
  ...["-threads", "2", "-filter_threads", "1", "-protocol_whitelist", "file"],
  ...["-format_whitelist", "wav", "-f", "wav", "-i", localMediaPath(path)],
  ...["-map", "0:a:0", "-vn", "-map_metadata", "-1"],
];

async function runLogged(args: readonly string[], options: AudioMixOptions): Promise<string> {
  const { stderr } = await new FfmpegExecutor(1).execute(args, {
    ...options,
    maxCaptureBytes: LOG_BYTES,
  });
  return stderr;
}
async function measure(
  path: string,
  format: "wav" | "mov",
  options: AudioMixOptions,
): Promise<LoudnessSummary> {
  return parseLoudnessSummary(
    await runLogged(
      buildFfmpegArgs({
        input: { path, format },
        output: { format: "null", maps: ["0:a:0"], audioFilters: [{ kind: "ebur128" }] },
      }),
      options,
    ),
  );
}
class Normalizer {
  private readonly goal: number;
  constructor(
    private readonly r: NormalizationRecipe,
    private readonly options: AudioMixOptions,
  ) {
    if (r.input === r.output) throw new Error("Normalization needs its own output file.");
    this.goal = boundedNumber(r.toleranceLu, 0.1, 5) * GOAL_SHARE;
    boundedNumber(r.integratedLufs, -36, -5);
    boundedNumber(r.maxTruePeakDbtp, -9, 0);
  }
  run(args: readonly string[]): Promise<string> {
    return runLogged(args, this.options);
  }
  /** What a listener gets: AAC coding can raise a true peak by more than a decibel. */
  private async measureEncoded(): Promise<LoudnessSummary> {
    const { output } = this.r,
      trial = `${output}.trial.mp4`;
    try {
      await this.run([
        ...inputArgs(output),
        ...["-c:a", "aac", "-b:a", "192k", "-f", "mp4", localMediaPath(trial)],
      ]);
      return await measure(trial, "mov", this.options);
    } finally {
      await rm(trial, { force: true });
    }
  }
  /**
   * Repeats `write` with a corrected target and ceiling until the encoded result is good enough,
   * because limiting swallows a part of every gain.
   */
  async converge(
    write: (targetLufs: number, ceilingDb: number) => Promise<void>,
  ): Promise<LoudnessSummary> {
    const { r, goal } = this;
    const pass = async (target: number, ceiling: number) => {
      await write(target, ceiling);
      const result = await this.measureEncoded(),
        missing = r.integratedLufs - result.integratedLufs,
        over = result.truePeakDbtp - (r.maxTruePeakDbtp - PEAK_MARGIN_DB);
      // A peak that is too high is worse than any distance to the target.
      return {
        target,
        ceiling,
        result,
        missing,
        over,
        miss: Math.abs(missing) + (over > 0 ? 100 : 0),
      };
    };
    const adjust = (value: number, by: number, min: number, max: number) =>
      Math.max(min, Math.min(max, Math.round((value + by) * 100) / 100));
    let last = await pass(r.integratedLufs, Math.max(-9, r.maxTruePeakDbtp - ENCODER_HEADROOM_DB)),
      best = last,
      /** Change of the result per LU of target. */
      response = 1;
    for (let n = 1; n < MAX_PASSES && best.miss > goal; n++) {
      const correction = last.missing / Math.max(MIN_RESPONSE, Math.min(1, response)),
        next = await pass(
          Math.abs(last.missing) > goal ? adjust(last.target, correction, -36, -5) : last.target,
          adjust(last.ceiling, -Math.max(0, last.over), -9, 0),
        );
      if (next.target !== last.target && next.ceiling === last.ceiling)
        response =
          (next.result.integratedLufs - last.result.integratedLufs) / (next.target - last.target);
      last = next;
      if (next.miss < best.miss) best = next;
    }
    // The file holds the last pass; the same settings write the best one again.
    return (best === last ? best : await pass(best.target, best.ceiling)).result;
  }
  /** Loudness of the input, or null when there is nothing to normalize. */
  async programme(): Promise<number | null> {
    const { integratedLufs } = await measure(this.r.input, "wav", this.options);
    return this.r.samples < GATING_BLOCK_SAMPLES ||
      integratedLufs <= (this.r.quietLufs ?? QUIET_PROGRAMME_LUFS)
      ? null
      : integratedLufs;
  }
}
/**
 * Two-pass loudnorm. The first pass measures the mix, the second gets the measured values back.
 * Returns false if the programme is too short or too quiet to normalize; its level then stays.
 * Whether the result is good enough is decided on the finished render, not here.
 */
export async function normalizeLoudness(
  r: NormalizationRecipe,
  options: AudioMixOptions,
): Promise<boolean> {
  const work = new Normalizer(r, options),
    programme = await work.programme();
  if (programme === null) {
    await work.run(buildLoudnessPassArgs(r, null));
    return false;
  }
  // Below its usual range, loudnorm would take a part of the sound for silence.
  const level =
    programme <= QUIET_PROGRAMME_LUFS
      ? r.integratedLufs
      : Math.min(programme, LOUDEST_PROGRAMME_LUFS);
  if (level !== programme) {
    const input = MixFile.open(localMediaPath(r.input), r.samples);
    try {
      input.scale(10 ** ((level - programme) / 20));
    } finally {
      input.close();
    }
  }
  const settings = (targetLufs: number, truePeakDb: number): LoudnessSettings => ({
    targetLufs,
    truePeakDb,
    loudnessRange: LOUDNESS_RANGE,
  });
  const first = settings(r.integratedLufs, Math.max(-9, r.maxTruePeakDbtp - ENCODER_HEADROOM_DB)),
    measured = parseLoudnessMeasurement(await work.run(buildLoudnessPassArgs(r, first)));
  const second = async (target: number, ceiling: number) => {
    await work.run(buildLoudnessPassArgs(r, { ...settings(target, ceiling), measured }));
  };
  if (r.corrected === false) await second(first.targetLufs, first.truePeakDb);
  else await work.converge(second);
  return true;
}
/** Integrated loudness of a float mix; `SILENT_PROGRAMME_LUFS` for silence. */
export async function programmeLoudness(input: string, options: AudioMixOptions): Promise<number> {
  return (await measure(input, "wav", options)).integratedLufs;
}
/**
 * Brings a mix to the target with one gain and a peak limiter. loudnorm raises quiet moments, which
 * would bring ducked music closer to the speech above it; here only limiting can do that. Returns
 * the squared gain over time, in steps of LEVEL_SAMPLES.
 */
export async function levelProgramme(
  r: NormalizationRecipe,
  options: AudioMixOptions,
): Promise<Float64Array> {
  const work = new Normalizer(r, options),
    programme = (await work.programme()) ?? r.integratedLufs;
  let gains: Float64Array = new Float64Array(0);
  await work.converge(async (target, ceiling) => {
    options.signal.throwIfAborted();
    await rm(r.output, { force: true });
    const input = MixFile.open(localMediaPath(r.input), r.samples),
      output = MixFile.create(localMediaPath(r.output), r.samples, false);
    try {
      gains = input.limitInto(output, 10 ** ((target - programme) / 20), 10 ** (ceiling / 20));
    } finally {
      input.close();
      output.close();
    }
  });
  return gains;
}
