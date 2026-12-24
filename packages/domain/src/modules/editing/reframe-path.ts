/** Plans the crop path of one clip from a subject track (US-310). Deterministic, no video access.
 *
 * Smoothing is a One Euro filter (Casiez et al., 2012). Compared with a Kalman filter it needs no
 * motion or noise model of a detector that does not exist yet: one parameter sets the smoothing of
 * a still subject, one lets it follow a moving subject without a long lag. */
import { DomainError } from "../../kernel/error.js";
import { frameTime, type FrameRate } from "../../kernel/time.js";
import {
  MAX_CLIP_REFRAME_POINTS,
  MAX_TIMELINE_REFRAME_POINTS,
  reframeAt,
  reframePoints,
  reframeWindow,
  restoreReframe,
  type ReframeAspect,
  type ReframeKeyframe,
  type ReframeSegment,
  type ReframeV1,
} from "./reframe.js";
import {
  MIN_SUBJECT_CONFIDENCE,
  type SubjectObservation,
  type SubjectTrackV1,
} from "./subject-track.js";

/** Lengths are shares of the crop window along the pan axis, so they hold at every resolution. */
export interface ReframeMotion {
  /** The window rests while the subject center is this close to the window center. */
  readonly deadZone: number;
  /** Space kept between the subject box and the window edge, if the box leaves that much. */
  readonly margin: number;
  /** Fastest pan, in windows per second. */
  readonly maxPanPerSecond: number;
  /** One Euro parameters, in hertz and hertz per (window per second). */
  readonly minCutoff: number;
  readonly beta: number;
  readonly derivativeCutoff: number;
  /** After a pan the window cannot reverse for this long. This is what rules out jitter. */
  readonly reversalHoldUs: number;
  /** Width of the centered average that eases a pan in and out. Shorter than the hold. */
  readonly easeUs: number;
  /** Largest accepted back-and-forth movement within the hold less the ease. See reframeJitter. */
  readonly maxJitter: number;
  readonly minConfidence: number;
  /** A shorter loss of the subject keeps the crop instead of switching the layout. */
  readonly bridgeUs: number;
  /** A shorter appearance is not worth a layout switch. */
  readonly minSubjectUs: number;
}
export const REFRAME_MOTION: ReframeMotion = Object.freeze({
  deadZone: 0.15,
  margin: 0.05,
  maxPanPerSecond: 1,
  minCutoff: 1,
  beta: 8,
  derivativeCutoff: 1,
  reversalHoldUs: 700_000,
  easeUs: 400_000,
  maxJitter: 0.005,
  minConfidence: MIN_SUBJECT_CONFIDENCE,
  bridgeUs: 1_000_000,
  minSubjectUs: 500_000,
});
export interface ReframePlanInput {
  /** Already parsed by parseSubjectTrack; null when the source has none. */
  readonly track: SubjectTrackV1 | null;
  readonly inPoint: bigint;
  readonly outPoint: bigint;
  readonly aspect: ReframeAspect;
  readonly frameRate: FrameRate;
  readonly noSubject: "center" | "blur";
  readonly maxPoints?: number;
}
/** The subject along the pan axis: its center and half its size. */
interface Extent {
  readonly center: number;
  readonly half: number;
}
interface Point extends Extent {
  readonly at: number;
}
interface Run {
  start: number;
  end: number;
  points: Point[];
}

function firstAfter(observations: readonly SubjectObservation[], time: number): number {
  let low = 0,
    high = observations.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (Number(observations[middle]!.atUs) > time) high = middle;
    else low = middle + 1;
  }
  return low;
}
/** Ranges with a subject, after bridging short losses and dropping short appearances. */
function subjectRuns(
  track: SubjectTrackV1,
  start: number,
  end: number,
  vertical: boolean,
  motion: ReframeMotion,
): Run[] {
  const found: Run[] = [];
  const add = (run: Run) => {
    const last = found.at(-1);
    if (last && run.start - last.end <= motion.bridgeUs) {
      last.end = run.end;
      for (const point of run.points) last.points.push(point);
    } else found.push(run);
  };
  for (const segment of track.segments) {
    const from = Number(segment.startUs),
      to = Number(segment.endUs);
    if (to <= start || from >= end) continue;
    let run: Run | null = null,
      doubtful = false;
    const all = segment.observations;
    // Many short clips can share one long track, so read only what this clip needs: from the last
    // trusted observation before it to the first one after it.
    let next = firstAfter(all, start);
    while (next > 0 && all[--next]!.confidence < motion.minConfidence);
    for (; next < all.length; next++) {
      const o = all[next]!,
        at = Number(o.atUs);
      if (o.confidence < motion.minConfidence) {
        doubtful = true;
        continue;
      }
      const half = (vertical ? o.height : o.width) / 2,
        point = { at, half, center: (vertical ? o.y : o.x) + half };
      if (run && doubtful && at - run.end > motion.bridgeUs) {
        add(run);
        run = null;
      }
      // Without doubtful observations before it, the first box holds from the segment start.
      if (!run) run = { start: doubtful ? at : from, end: at, points: [] };
      run.points.push(point);
      run.end = at;
      doubtful = false;
      if (at >= end) break;
    }
    if (!run) continue;
    if (!doubtful) run.end = to;
    add(run);
  }
  const visible = found
    .map((r) => ({ ...r, start: Math.max(r.start, start), end: Math.min(r.end, end) }))
    .filter((r) => r.end - r.start >= Math.min(motion.minSubjectUs, end - start));
  const [first, last] = [visible[0], visible.at(-1)];
  if (first && first.start - start <= motion.bridgeUs) first.start = start;
  if (last && end - last.end <= motion.bridgeUs) last.end = end;
  return visible;
}
/** Linear interpolation for increasing times. */
function sampler(points: readonly Point[]): (at: number) => Extent {
  let i = 0;
  return (at) => {
    while (i + 1 < points.length && points[i + 1]!.at <= at) i++;
    const a = points[i]!,
      b = points[i + 1];
    if (!b || at <= a.at) return a;
    const share = (at - a.at) / (b.at - a.at);
    return {
      center: a.center + (b.center - a.center) * share,
      half: a.half + (b.half - a.half) * share,
    };
  };
}
function oneEuro(motion: ReframeMotion, seconds: number): (value: number) => number {
  const alpha = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * seconds));
  let value: number | null = null,
    speed = 0;
  return (next) => {
    if (value === null) return (value = next);
    speed += alpha(motion.derivativeCutoff) * ((next - value) / seconds - speed);
    value += alpha(motion.minCutoff + motion.beta * Math.abs(speed)) * (next - value);
    return value;
  };
}
/** Where the window may rest for one frame: the dead zone, less the positions that would cut the
 * subject. Everything is measured in windows; `slack` is the last offset inside the picture. */
function restingRange(
  { center, half }: Extent,
  slack: number,
  motion: ReframeMotion,
): readonly [number, number] {
  const inside = (v: number) => Math.min(slack, Math.max(0, v)),
    reach = Math.min(motion.deadZone, Math.max(0, 0.5 - half - motion.margin)),
    target = inside(center - 0.5);
  // Next to the picture edge the target is not centered on the subject, which leaves less room.
  return [
    Math.min(target, inside(center - 0.5 - reach)),
    Math.max(target, inside(center - 0.5 + reach)),
  ];
}
/** Window offsets per frame, in windows: One Euro, dead zone, reversal hold and pan speed. */
function follow(
  subject: (at: number) => Extent,
  times: readonly number[],
  seconds: number,
  slack: number,
  motion: ReframeMotion,
): number[] {
  const center = oneEuro(motion, seconds),
    half = oneEuro(motion, seconds),
    ranges = times.map((time) => {
      const s = subject(time);
      return restingRange({ center: center(s.center), half: half(s.half) }, slack, motion);
    }),
    step = motion.maxPanPerSecond * seconds;
  // Start where the window can rest longest, not on the first and possibly noisy box.
  let [low, high] = ranges[0]!;
  for (const [a, b] of ranges) {
    if (Math.max(low, a) > Math.min(high, b)) break;
    [low, high] = [Math.max(low, a), Math.min(high, b)];
  }
  let position = (low + high) / 2,
    direction = 0,
    movedAt = -Infinity;
  return ranges.map(([a, b], i) => {
    const distance = Math.min(b, Math.max(a, position)) - position,
      way = Math.sign(distance);
    if (way && (way === direction || times[i]! - movedAt >= motion.reversalHoldUs)) {
      position += way * Math.min(Math.abs(distance), step);
      direction = way;
      movedAt = times[i]!;
    }
    return position;
  });
}
/** Centered moving average. It never adds a reversal, and never exceeds the speed or the range of
 * its input. The width shrinks towards both ends. */
function ease(values: readonly number[], width: number): number[] {
  const sums = [0];
  for (const v of values) sums.push(sums.at(-1)! + v);
  return values.map((_, i) => {
    const reach = Math.min(Math.floor(width / 2), i, values.length - 1 - i);
    return (sums[i + reach + 1]! - sums[i - reach]!) / (2 * reach + 1);
  });
}
/** Fewest samples whose linear interpolation stays within the tolerance (swinging door); null as
 * soon as there are more than `most`. */
function simplify(
  times: readonly number[],
  values: readonly number[],
  tolerance: number,
  most: number,
): number[] | null {
  const kept = [0];
  let anchor = 0,
    low = -Infinity,
    high = Infinity;
  for (let i = 1; i < times.length; i++) {
    const slope = (offset: number) =>
      (values[i]! + offset - values[anchor]!) / (times[i]! - times[anchor]!);
    if (slope(0) < low || slope(0) > high) {
      anchor = i - 1;
      kept.push(anchor);
      if (kept.length > most) return null;
      [low, high] = [-Infinity, Infinity];
    }
    low = Math.max(low, slope(-tolerance));
    high = Math.min(high, slope(tolerance));
  }
  const last = times.length - 1;
  // A path that rests at its end needs no closing keyframe: the last value is held.
  if (last > 0 && values[last] !== values[kept.at(-1)!]) kept.push(last);
  return kept;
}
/** Accepted deviations from the smoothed path, in windows. The last one is the documented limit. */
const TOLERANCES = [0.001, 0.002, 0.004, 0.008, 0.016, 0.02] as const;

/** The paths of one clip that fit its size limit and have no jitter, from the finest to the
 * smallest. There is at least one. */
function pathOptions(input: ReframePlanInput, motion: ReframeMotion): ReframeV1[] {
  const { track, aspect } = input,
    start = Number(input.inPoint),
    end = Number(input.outPoint),
    maxPoints = Math.min(input.maxPoints ?? MAX_CLIP_REFRAME_POINTS, MAX_CLIP_REFRAME_POINTS);
  if (end <= start) throw new DomainError("Reframe range must be positive.");
  const plain = (from: number, to: number): ReframeSegment => ({
    startUs: String(from),
    endUs: String(to),
    layout: input.noSubject,
    keyframes: [],
  });
  if (!track) return [{ schemaVersion: "1.0.0", aspect, segments: [plain(start, end)] }];
  const source = { width: track.width, height: track.height },
    window = reframeWindow(source, aspect),
    vertical = window.height < source.height,
    size = vertical ? window.height : window.width,
    // Rounded down, so that a rounded keyframe can never leave the picture.
    slack = Math.floor((vertical ? source.height - size : source.width - size) * 100) / 100,
    seconds = Number(input.frameRate.denominator) / Number(input.frameRate.numerator);
  const paths = subjectRuns(track, start, end, vertical, motion).map((run) => {
    const at = sampler(run.points),
      times: number[] = [];
    for (let i = 0n; ; i++) {
      const time = run.start + Number(frameTime(i, input.frameRate));
      if (time >= run.end) break;
      times.push(time);
    }
    const subject = (time: number) => {
        const { center, half } = at(time);
        return { center: center / size, half: half / size };
      },
      path = follow(subject, times, seconds, slack / size, motion),
      values = ease(path, motion.easeUs / 1e6 / seconds).map(
        (v) => Math.round(Math.min(slack, Math.max(0, v * size)) * 100) / 100,
      );
    return { run, times, values };
  });
  /** Null when the path has more points than the limit. A long track can miss it many times over, so
   * the rest of such a path is not built. */
  const build = (tolerance: number, limit: number): ReframeSegment[] | null => {
    const segments: ReframeSegment[] = [];
    let cursor = start,
      points = 0;
    for (const { run, times, values } of paths) {
      if (run.start > cursor) {
        segments.push(plain(cursor, run.start));
        points++;
      }
      const kept = simplify(times, values, tolerance, limit - points - 1);
      if (!kept) return null;
      points += 1 + kept.length;
      segments.push({
        startUs: String(run.start),
        endUs: String(run.end),
        layout: "track",
        keyframes: kept.map((i): ReframeKeyframe => {
          const value = values[i]!;
          return { atUs: String(times[i]), x: vertical ? 0 : value, y: vertical ? value : 0 };
        }),
      });
      cursor = run.end;
    }
    if (cursor < end) {
      segments.push(plain(cursor, end));
      points++;
    }
    return points > limit ? null : segments;
  };
  const options: ReframeV1[] = [];
  let limit = maxPoints,
    jitters = false;
  for (const tolerance of TOLERANCES) {
    // A coarser path is only worth it when it is smaller.
    const segments = build(size * tolerance, limit);
    if (!segments) continue;
    const path: ReframeV1 = {
      schemaVersion: "1.0.0",
      aspect,
      ...(paths.length ? { source } : {}),
      segments,
    };
    if (reframeJitter(path, input.frameRate, motion) > motion.maxJitter) {
      jitters = true;
      continue;
    }
    options.push(path);
    limit = reframePoints(path) - 1;
  }
  if (options.length === 0)
    throw new DomainError(
      jitters
        ? "The crop path exceeds the jitter threshold."
        : "The subject track needs a crop path above the size limit.",
    );
  return options;
}
/** Plans the clips of one timeline together. Long, busy tracks trade a slightly coarser path for
 * the size limits: the largest paths give way first, so a clip that needs few points leaves the
 * rest to the others. */
export function planReframes(
  inputs: readonly ReframePlanInput[],
  motion: ReframeMotion = REFRAME_MOTION,
): ReframeV1[] {
  const clips = inputs.map((input) => {
    const options = pathOptions(input, motion);
    return { options, points: options.map(reframePoints), chosen: 0 };
  });
  const size = (clip: (typeof clips)[number]) => clip.points[clip.chosen]!;
  let total = clips.reduce((sum, clip) => sum + size(clip), 0);
  while (total > MAX_TIMELINE_REFRAME_POINTS) {
    const largest = clips
      .filter((clip) => clip.chosen + 1 < clip.points.length)
      .reduce<(typeof clips)[number] | null>((a, b) => (a && size(a) >= size(b) ? a : b), null);
    if (!largest) throw new DomainError("The subject tracks need crop paths above the size limit.");
    total -= size(largest);
    largest.chosen++;
    total += size(largest);
  }
  return clips.map(({ options, chosen }) => restoreReframe(options[chosen]));
}
/** Plans one clip on its own. */
export function planReframe(input: ReframePlanInput, motion?: ReframeMotion): ReframeV1 {
  return planReframes([input], motion)[0]!;
}
/** Largest back-and-forth movement of the window, in windows, within the reversal hold less the
 * ease: distance travelled minus distance gained. A pan in one direction has none. */
export function reframeJitter(
  value: ReframeV1,
  rate: FrameRate,
  motion: ReframeMotion = REFRAME_MOTION,
): number {
  if (!value.source) return 0;
  const window = reframeWindow(value.source, value.aspect),
    span = motion.reversalHoldUs - motion.easeUs;
  let worst = 0;
  for (const segment of value.segments) {
    if (segment.layout !== "track") continue;
    const start = Number(segment.startUs),
      length = Number(segment.endUs) - start,
      travelled = [0],
      positions: number[] = [];
    let first = 0;
    for (let i = 0; ; i++) {
      const time = Number(frameTime(BigInt(i), rate));
      if (time >= length) break;
      const at = reframeAt(value, start + time);
      positions.push(at.x / window.width + at.y / window.height);
      if (i > 0) travelled.push(travelled[i - 1]! + Math.abs(positions[i]! - positions[i - 1]!));
      while (time - Number(frameTime(BigInt(first), rate)) > span) first++;
      worst = Math.max(
        worst,
        travelled[i]! - travelled[first]! - Math.abs(positions[i]! - positions[first]!),
      );
    }
  }
  return worst;
}
