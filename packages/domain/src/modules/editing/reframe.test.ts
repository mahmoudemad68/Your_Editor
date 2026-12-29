import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { DomainError } from "../../kernel/error.js";
import { frameRate, frameTime } from "../../kernel/time.js";
import {
  CommandBus,
  DeleteRange,
  InsertClip,
  MoveClip,
  ReframeTimeline,
  SplitClip,
  TrimClip,
  applyCommand,
  applyInverse,
  parseCommand,
  parseCommandLog,
  replay,
} from "./commands.js";
import { REFRAME_MOTION, planReframe, planReframes, reframeJitter } from "./reframe-path.js";
import {
  MAX_CLIP_REFRAME_POINTS,
  MAX_TIMELINE_REFRAME_POINTS,
  REFRAME_ASPECTS,
  reframeAt,
  reframePoints,
  reframeWindow,
  restoreReframe,
  sliceReframe,
  type ReframeAspect,
  type ReframeV1,
} from "./reframe.js";
import {
  MAX_SUBJECT_OBSERVATIONS,
  parseSubjectTrack,
  type SubjectSegment,
  type SubjectTrackV1,
} from "./subject-track.js";
import { Clip, Effect, Timeline, Track } from "./timeline.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const rate = frameRate(30n, 1n);
const at = (frame: number) => Number(frameTime(BigInt(frame), rate));
const HD = { width: 1920, height: 1080 };
/** Deterministic noise: a linear congruential generator with a Box-Muller transform. */
function noise(seed: number) {
  const uniform = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const gaussian = () =>
    Math.sqrt(-2 * Math.log(uniform() + 1e-9)) * Math.cos(2 * Math.PI * uniform());
  return { uniform, gaussian };
}
function subjectTrack(
  segments: SubjectSegment[],
  frames: number,
  size: { width: number; height: number } = HD,
): SubjectTrackV1 {
  return parseSubjectTrack({
    schemaVersion: "1.0.0",
    assetId: id(4),
    sourceSha256: "a".repeat(64),
    sourceDurationUs: String(at(frames)),
    ...size,
    producer: { name: "synthetic", version: "1.0.0" },
    segments,
  });
}
/** A talking person as a detector would report it: 8 px position noise, 3% size noise, dropped
 * frames. `truth` holds the exact box, which the path must keep in the picture. */
function person(center: (seconds: number) => number, frames = 900, seed = 7) {
  const { uniform, gaussian } = noise(seed),
    width = 220,
    truth: [number, number][] = [],
    observations = [];
  for (let i = 0; i < frames; i++) {
    const c = Math.min(HD.width - width / 2, Math.max(width / 2, center(i / 30)));
    truth.push([c - width / 2, c + width / 2]);
    if (uniform() < 0.05) continue;
    const w = width * (1 + 0.03 * gaussian()),
      x = Math.min(HD.width - w, Math.max(0, c + 8 * gaussian() - w / 2)),
      confidence = 0.6 + 0.39 * uniform();
    observations.push({ atUs: String(at(i)), x, y: 200, width: w, height: 280, confidence });
  }
  return {
    truth,
    track: subjectTrack([{ startUs: "0", endUs: String(at(frames)), observations }], frames),
  };
}
const plan = (
  track: SubjectTrackV1 | null,
  frames: number,
  change: Partial<Parameters<typeof planReframe>[0]> = {},
) =>
  planReframe({
    track,
    inPoint: 0n,
    outPoint: BigInt(at(frames)),
    aspect: "9:16",
    frameRate: rate,
    noSubject: "center",
    ...change,
  });
const box = (frame: number, x: number, confidence = 0.9) => ({
  atUs: String(at(frame)),
  x,
  y: 100,
  width: 200,
  height: 200,
  confidence,
});
const boxes = (from: number, to: number, x: number, confidence = 0.9) =>
  Array.from({ length: to - from }, (_, i) => box(from + i, x, confidence));
const segment = (from: number, to: number, x: number): SubjectSegment => ({
  startUs: String(at(from)),
  endUs: String(at(to)),
  observations: boxes(from, to, x),
});

describe("US-310 crop path of a tracked subject", () => {
  const scenes: Record<string, (seconds: number) => number> = {
    "still speaker": () => 900,
    "swaying speaker": (t) => 960 + 60 * Math.sin(2 * t) + 25 * Math.sin(5 * t),
    "walk, stop, and walk to the edge": (t) =>
      t < 5 ? 500 : t < 9 ? 500 + (t - 5) * 220 : t < 16 ? 1380 : 1380 - (t - 16) * 150,
    "pacing across the stage": (t) => 960 + 550 * Math.sin(0.5 * t),
    "quick reversals": (t) => 960 + 600 * Math.sin(0.9 * t),
  };
  for (const [name, center] of Object.entries(scenes))
    it(`keeps the subject in the 9:16 frame without jitter: ${name}`, () => {
      const { track, truth } = person(center),
        path = plan(track, truth.length),
        { width } = reframeWindow(HD, "9:16"),
        xs = truth.map((_, i) => reframeAt(path, at(i)).x);
      const inside = truth.filter(([a, b], i) => a >= xs[i]! && b <= xs[i]! + width).length;
      expect(inside / truth.length).toBeGreaterThanOrEqual(0.95);
      expect(reframeJitter(path, rate)).toBeLessThanOrEqual(REFRAME_MOTION.maxJitter);
      // The window also moves evenly: its speed changes far less than that of the raw boxes.
      const roughness = (v: readonly number[]) =>
        Math.sqrt(
          v.slice(2).reduce((sum, x, i) => sum + (x - 2 * v[i + 1]! + v[i]!) ** 2, 0) / v.length,
        );
      const raw = track.segments[0]!.observations.map((o) => o.x + o.width / 2);
      expect(roughness(xs)).toBeLessThan(roughness(raw) / 10);
      const fastest = Math.max(...xs.slice(1).map((x, i) => Math.abs(x - xs[i]!)));
      expect(fastest).toBeLessThanOrEqual((REFRAME_MOTION.maxPanPerSecond * width) / 30 + 1);
      for (const x of xs) expect(x >= 0 && x <= HD.width - width).toBe(true);
    });
  it("does not move at all for movement inside the dead zone", () => {
    expect(plan(person(scenes["still speaker"]!).track, 900).segments[0]!.keyframes).toHaveLength(
      1,
    );
  });
  it("jumps no faster than the maximum pan speed when the subject teleports", () => {
    const track = subjectTrack(
      [
        {
          startUs: "0",
          endUs: String(at(120)),
          observations: [...boxes(0, 60, 100), ...boxes(60, 120, 1600)],
        },
      ],
      120,
    );
    const path = plan(track, 120),
      xs = Array.from({ length: 120 }, (_, i) => reframeAt(path, at(i)).x);
    const { width } = reframeWindow(HD, "9:16");
    expect(xs[0]).toBeLessThan(100);
    expect(xs[119]! + width).toBeGreaterThan(1000);
    for (let i = 1; i < xs.length; i++)
      expect(xs[i]! - xs[i - 1]!).toBeLessThanOrEqual(width / 30 + 1);
  });
  it("pans along the only free axis of every target ratio", () => {
    const tall = { width: 1080, height: 1920 },
      observations = [0, 60].map((f) => ({ ...box(f, 400), y: f ? 1500 : 100 }));
    const range = { startUs: "0", endUs: String(at(90)), observations };
    const wide = plan(subjectTrack([range], 90, tall), 90, { aspect: "16:9" }).segments[0]!
      .keyframes;
    expect(wide.every((k) => k.x === 0)).toBe(true);
    expect(wide.at(-1)!.y).toBeGreaterThan(wide[0]!.y);
    // A source that already has the ratio has nothing to pan over.
    expect(plan(subjectTrack([range], 90, tall), 90).segments[0]!.keyframes).toEqual([
      { atUs: "0", x: 0, y: 0 },
    ]);
    const square = plan(subjectTrack([segment(0, 90, 1700)], 90), 90, { aspect: "1:1" });
    expect(square.segments[0]!.keyframes).toEqual([{ atUs: "0", x: 840, y: 0 }]);
  });
  it("interpolates sparse keyframes and holds a subject wider than the window in the middle", () => {
    const wide = { ...box(0, 400), width: 900 };
    const track = subjectTrack([{ startUs: "0", endUs: String(at(90)), observations: [wide] }], 90);
    expect(plan(track, 90).segments[0]!.keyframes).toEqual([{ atUs: "0", x: 546.25, y: 0 }]);
  });
  it("never emits a path above the configured jitter threshold", () => {
    const frames = 300,
      track = subjectTrack(
        [
          {
            startUs: "0",
            endUs: String(at(frames)),
            observations: Array.from({ length: frames }, (_, i) => box(i, i % 6 < 3 ? 300 : 1300)),
          },
        ],
        frames,
      );
    const input = {
      track,
      inPoint: 0n,
      outPoint: BigInt(at(frames)),
      aspect: "9:16",
      frameRate: rate,
      noSubject: "center",
    } as const;
    const jitter = reframeJitter(planReframe(input), rate);
    expect(jitter).toBeLessThanOrEqual(REFRAME_MOTION.maxJitter);
    const stricter = (maxJitter: number) => ({ ...REFRAME_MOTION, maxJitter });
    // A coarser path may still meet a stricter threshold; without one the clip is refused.
    const other = reframeJitter(planReframe(input, stricter(jitter / 2 - 1e-9)), rate);
    expect(other).toBeLessThan(jitter / 2);
    expect(() => planReframe(input, stricter(0))).toThrow(/jitter/);
  });
  it("holds its invariants for arbitrary tracks", () => {
    const observation = fc.record({
      gap: fc.integer({ min: 1, max: 60 }),
      x: fc.double({ min: 0, max: 1700, noNaN: true }),
      confidence: fc.double({ min: 0, max: 1, noNaN: true }),
      split: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.array(observation, { minLength: 1, maxLength: 60 }),
        fc.integer({ min: 0, max: 100 }),
        fc.constantFrom<ReframeAspect>("9:16", "1:1", "16:9"),
        (input, from, aspect) => {
          let frame = 0;
          const segments: SubjectSegment[] = [];
          for (const o of input) {
            frame += o.gap;
            const entry = box(frame, o.x, o.confidence),
              last = segments.at(-1);
            if (last && !o.split) {
              last.observations.push(entry);
              last.endUs = String(at(frame + 1));
            } else
              segments.push({
                startUs: entry.atUs,
                endUs: String(at(frame + 1)),
                observations: [entry],
              });
          }
          const end = frame + 200,
            inPoint = BigInt(at(from)),
            path = plan(subjectTrack(segments, end), end, { inPoint, aspect });
          // restoreReframe has checked order, contiguity and bounds.
          expect(path.segments[0]!.startUs).toBe(String(inPoint));
          expect(path.segments.at(-1)!.endUs).toBe(String(at(end)));
          expect(reframeJitter(path, rate)).toBeLessThanOrEqual(REFRAME_MOTION.maxJitter);
        },
      ),
      { numRuns: 200, seed: 310 },
    );
  }, 30_000);
});

describe("US-310 the largest subject track: one hour with a box in each of its 108000 frames", () => {
  const hour = MAX_SUBJECT_OBSERVATIONS;
  let segment: SubjectSegment;
  // Generated once: both tests only read it.
  beforeAll(() => {
    segment = {
      startUs: "0",
      endUs: String(at(hour)),
      observations: Array.from({ length: hour }, (_, i) =>
        box(i, Math.round(860 + 800 * Math.sin(i / 40))),
      ),
    };
  });
  /** A track that counts how often an observation is read. Reading them again and again is what
   * would make a long track slow, and the count shows it on a machine of any speed. */
  const counted = (track: SubjectTrackV1) => {
    const reads = { count: 0 },
      watch = (observations: SubjectSegment["observations"]) =>
        new Proxy(observations, {
          get(target, key) {
            if (key !== "length") reads.count++;
            return Reflect.get(target, key) as unknown;
          },
        }),
      segments = track.segments.map((s) => ({ ...s, observations: watch(s.observations) }));
    return { reads, track: { ...track, segments } };
  };
  it("accepts a one-hour track and reads only the part a clip needs", () => {
    const parsed = subjectTrack([segment], hour);
    expect(parsed.segments[0]!.observations).toHaveLength(108_000);
    const { reads, track } = counted(parsed),
      // From the middle, so that a scan from either end shows.
      [from, to] = [54_000, 57_000],
      part = plan(track, to, { inPoint: BigInt(at(from)), maxPoints: 400 });
    expect(part.segments[0]!.keyframes.length).toBeLessThan(400);
    // The clip's own frames, a neighbour on each side, and a binary search for the first one.
    expect(reads.count).toBeLessThanOrEqual(to - from + 2 + Math.ceil(Math.log2(hour)));
  });
  it("refuses the path of a one-hour track in one pass, and never cuts it short", () => {
    // The test above parses the same track. This one is about planning, so it does not parse again.
    const empty = subjectTrack([], hour),
      { reads, track } = counted({ ...empty, segments: [segment] });
    expect(() => plan(track, hour)).toThrow(/size limit/);
    expect(reads.count).toBeGreaterThanOrEqual(hour);
    expect(reads.count).toBeLessThanOrEqual(hour + 1 + Math.ceil(Math.log2(hour)));
    // Takes 0.6 s, and took 6 s on an overloaded 4-core machine (load 29).
  }, 30_000);
});

describe("US-310 size limits of a crop path", () => {
  /** Largest distance between two paths of one source, in windows, within one tracked segment.
   * Both are linear between keyframes, so it is reached at a keyframe or at an end of the range. */
  const deviation = (
    a: ReframeV1,
    b: ReframeV1,
    from: number,
    to: number,
    aspect: ReframeAspect,
  ) => {
    const { width, height } = reframeWindow(HD, aspect),
      [first, last] = [at(from), at(to - 1)],
      keyframes = [a, b].flatMap((path) => path.segments.flatMap((s) => s.keyframes)),
      times = keyframes.map((k) => Number(k.atUs)).filter((time) => time > first && time < last);
    return Math.max(
      ...[first, last, ...times].map((time) => {
        const [p, q] = [reframeAt(a, time), reframeAt(b, time)];
        return Math.max(Math.abs(p.x - q.x) / width, Math.abs(p.y - q.y) / height);
      }),
    );
  };
  // The finest path itself is within 0.1% of the smoothed one.
  const LIMIT = 0.02 + 0.001 + 1e-9;
  /** Half-second ranges, 1.6 s apart, in which the subject starts to walk after 0.3 s. A straight
   * line misses that path by 2.2% of the window. */
  const starts = (count: number) =>
    subjectTrack(
      Array.from({ length: count }, (_, n): SubjectSegment => ({
        startUs: String(at(n * 48)),
        endUs: String(at(n * 48 + 15)),
        observations: Array.from({ length: 15 }, (_, i) =>
          box(n * 48 + i, 400 + 40 * Math.max(0, i - 9)),
        ),
      })),
      count * 48 - 33,
    );
  it("refuses a path that fits its limit only above a deviation of 2%", () => {
    const frames = 500 * 48 - 33;
    expect(at(frames)).toBe(798_900_000);
    expect(() => plan(starts(500), frames)).toThrow(/size limit/);
  });
  it("accepts the coarsest path within a deviation of 2%", () => {
    const track = starts(400),
      path = plan(track, 400 * 48 - 33);
    expect(reframePoints(path)).toBe(MAX_CLIP_REFRAME_POINTS - 1);
    for (const n of [0, 1, 399]) {
      const [from, to] = [n * 48, n * 48 + 15],
        fine = plan(track, to, { inPoint: BigInt(at(from)) });
      expect(deviation(path, fine, from, to, "9:16")).toBeLessThanOrEqual(LIMIT);
    }
  });
  it("accepts a path that fills its limit exactly with keyframes, and coarsens it for one less", () => {
    // One pan, then rest: the path needs no closing keyframe, so its last turn takes the last point.
    const track = subjectTrack(
        [
          {
            startUs: "0",
            endUs: String(at(150)),
            observations: [...boxes(0, 30, 300), ...boxes(30, 150, 1300)],
          },
        ],
        150,
      ),
      fine = plan(track, 150),
      points = reframePoints(fine);
    expect(Number(fine.segments[0]!.keyframes.at(-1)!.atUs)).toBeLessThan(at(149));
    expect(plan(track, 150, { maxPoints: points })).toEqual(fine);
    expect(reframePoints(plan(track, 150, { maxPoints: points - 1 }))).toBeLessThan(points);
  });
  it("keeps every accepted path within a deviation of 2%", () => {
    // Planning costs time per frame. The bound keeps the work of all runs, and so the duration on
    // a busy machine, far from the test timeout.
    const maxFrames = 120,
      outcomes = { finest: 0, coarser: 0, "size limit": 0, jitter: 0 };
    let worst = 0;
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 1700 }), { minLength: 2, maxLength: 40 }),
        fc.integer({ min: 5, max: 45 }),
        fc.integer({ min: 2, max: 40 }),
        fc.constantFrom<ReframeAspect>("9:16", "1:1"),
        (all, gap, maxPoints, aspect) => {
          const xs = all.slice(0, Math.floor(maxFrames / gap)),
            frames = xs.length * gap,
            observations = xs.map((x, i) => box(i * gap, x)),
            track = subjectTrack(
              [{ startUs: "0", endUs: String(at(frames)), observations }],
              frames,
            ),
            fine = plan(track, frames, { aspect });
          let path: ReframeV1;
          try {
            path = plan(track, frames, { aspect, maxPoints });
          } catch (error) {
            expect(error).toBeInstanceOf(DomainError);
            const reason = /size limit|jitter/.exec((error as DomainError).message)?.[0];
            outcomes[reason as "size limit" | "jitter"]++;
            return;
          }
          outcomes[reframePoints(path) < reframePoints(fine) ? "coarser" : "finest"]++;
          expect(reframePoints(path)).toBeLessThanOrEqual(maxPoints);
          const distance = deviation(path, fine, 0, frames, aspect);
          expect(distance).toBeLessThanOrEqual(LIMIT);
          worst = Math.max(worst, distance);
        },
      ),
      { numRuns: 150, seed: 310 },
    );
    // The seed fixes the cases, so this shows that they still reach every outcome and
    // the coarsest accepted path.
    expect(outcomes.coarser).toBeGreaterThan(20);
    expect(Math.min(...Object.values(outcomes))).toBeGreaterThanOrEqual(10);
    expect(worst).toBeGreaterThan(0.016 + 0.001);
  }, 30_000);
  const clip = (track: SubjectTrackV1 | null, frames: number) => ({
    track,
    inPoint: 0n,
    outPoint: BigInt(at(frames)),
    aspect: "9:16" as const,
    frameRate: rate,
    noSubject: "center" as const,
  });
  const sizes = (paths: readonly ReframeV1[]) => paths.map(reframePoints);
  it("fills the limits of a clip and of a timeline exactly, and refuses one point more", () => {
    // Subjects that stand still: 667 ranges with one keyframe each and the 666 gaps between them.
    const still = (count: number) =>
        subjectTrack(
          Array.from({ length: count }, (_, n) => ({
            startUs: String(at(n * 48)),
            endUs: String(at(n * 48 + 15)),
            observations: [box(n * 48, 400)],
          })),
          count * 48,
        ),
      full = clip(still(667), 667 * 48 - 33);
    expect(sizes(planReframes([full, full, full, full]))).toEqual([2000, 2000, 2000, 2000]);
    expect(4 * MAX_CLIP_REFRAME_POINTS).toBe(MAX_TIMELINE_REFRAME_POINTS);
    expect(() => planReframes([full, full, full, full, clip(null, 90)])).toThrow(/size limit/);
    // The gap after the last range makes 2001.
    expect(() => planReframes([clip(still(667), 667 * 48)])).toThrow(/size limit/);
    expect(planReframes([])).toEqual([]);
  });
  it("makes the largest paths coarser first and only as far as the timeline needs", () => {
    const busy = clip(person((t) => 960 + 550 * Math.sin(0.5 * t), 9000).track, 9000),
      calm = clip(person((t) => 960 + 600 * Math.sin(0.9 * t), 300).track, 300),
      [large, small] = [planReframe(busy), planReframe(calm)],
      copies = Math.floor(MAX_TIMELINE_REFRAME_POINTS / reframePoints(large)) + 1,
      paths = planReframes([calm, ...Array<typeof busy>(copies).fill(busy)]),
      used = sizes(paths);
    expect(paths[0]).toEqual(small);
    expect(used.reduce((a, b) => a + b)).toBeLessThanOrEqual(MAX_TIMELINE_REFRAME_POINTS);
    expect(used.slice(1).some((points) => points < reframePoints(large))).toBe(true);
    expect(used.at(-1)).toBe(reframePoints(large));
    // Takes 1 s, and took 7 s on an overloaded 4-core machine (load 22).
  }, 30_000);
  it("lets another clip give way when a coarser path would jitter", () => {
    const quick = clip(person((t) => 960 + 600 * Math.sin(0.9 * t), 9000).track, 9000),
      slow = clip(person((t) => 960 + 550 * Math.sin(0.5 * t), 8000).track, 8000),
      finest = planReframe(quick),
      // The quick path has the most points, but every smaller one is above the threshold.
      smaller = { ...quick, maxPoints: reframePoints(finest) - 1 };
    expect(() => planReframe(smaller)).toThrow(/jitter/);
    expect(reframePoints(finest)).toBeGreaterThan(reframePoints(planReframe(slow)));
    const paths = planReframes([quick, ...Array<typeof slow>(5).fill(slow)]);
    expect(paths[0]).toEqual(finest);
    expect(sizes(paths).slice(1)).not.toEqual(Array(5).fill(reframePoints(planReframe(slow))));
    // Takes 1.5 s, and took 8 s on an overloaded 4-core machine (load 22).
  }, 30_000);
});

describe("US-310 ranges without a subject", () => {
  const layouts = (path: ReframeV1) =>
    path.segments.map((s) => [s.layout, Number(s.startUs), Number(s.endUs)]);
  it("uses one fallback segment without a track or with an empty one", () => {
    for (const noSubject of ["center", "blur"] as const) {
      const expected = [{ startUs: "0", endUs: "3000000", layout: noSubject, keyframes: [] }];
      expect(plan(null, 90, { noSubject })).toEqual({
        schemaVersion: "1.0.0",
        aspect: "9:16",
        segments: expected,
      });
      expect(plan(subjectTrack([], 90), 90, { noSubject }).segments).toEqual(expected);
    }
    expect(reframeJitter(plan(null, 90), rate)).toBe(0);
  });
  it("switches the layout for a long absence and resets the path after it", () => {
    const track = subjectTrack([segment(0, 60, 100), segment(150, 240, 1600)], 300),
      path = plan(track, 300, { noSubject: "blur" });
    expect(layouts(path)).toEqual([
      ["track", 0, at(60)],
      ["blur", at(60), at(150)],
      ["track", at(150), at(240)],
      ["blur", at(240), at(300)],
    ]);
    // No pan from the old position: the first frame after the gap already shows the subject.
    expect(reframeAt(path, at(150)).x).toBeGreaterThan(1200);
    expect(reframeAt(path, at(100))).toEqual({ layout: "blur", x: 0, y: 0 });
  });
  it("starts every clip from its own subject position", () => {
    const track = subjectTrack([segment(0, 60, 100), segment(60, 120, 1600)], 120);
    const second = plan(track, 120, { inPoint: BigInt(at(60)) });
    expect(second.segments[0]!.keyframes).toHaveLength(1);
    expect(second.segments[0]!.keyframes[0]!.x).toBeGreaterThan(1300);
  });
  it("bridges short losses and doubtful boxes, and drops short appearances", () => {
    const observations = [
        ...boxes(0, 60, 500),
        ...boxes(60, 80, 1500, 0.1),
        ...boxes(80, 150, 500),
      ],
      whole = { startUs: "0", endUs: String(at(150)), observations };
    expect(plan(subjectTrack([whole], 150), 150).segments).toHaveLength(1);
    const doubtful = {
      ...whole,
      observations: [
        ...boxes(0, 40, 1500, 0.1),
        ...boxes(40, 60, 500),
        ...boxes(60, 110, 1500, 0.1),
        ...boxes(110, 130, 500),
        ...boxes(130, 150, 1500, 0.1),
      ],
    };
    expect(layouts(plan(subjectTrack([doubtful], 150), 150))).toEqual([
      ["center", 0, at(40)],
      ["track", at(40), at(59)],
      ["center", at(59), at(110)],
      ["track", at(110), at(150)],
    ]);
    // A clip that starts inside a doubtful range still knows the last trusted box.
    expect(
      plan(subjectTrack([whole], 150), 150, { inPoint: BigInt(at(70)) }).segments,
    ).toHaveLength(1);
    const allDoubtful = { ...whole, observations: boxes(0, 150, 500, 0.2) };
    expect(layouts(plan(subjectTrack([allDoubtful], 150), 150))).toEqual([["center", 0, at(150)]]);
    expect(layouts(plan(subjectTrack([segment(60, 70, 500)], 150), 150))).toEqual([
      ["center", 0, at(150)],
    ]);
    // A clip shorter than the minimum appearance still follows a subject that fills it.
    expect(layouts(plan(subjectTrack([segment(0, 5, 500)], 5), 5))).toEqual([["track", 0, at(5)]]);
  });
  it("rejects an empty range", () => {
    expect(() => plan(null, 0)).toThrow(/positive/);
  });
});

describe("US-310 untrusted subject tracks", () => {
  const valid = () =>
    structuredClone(
      subjectTrack([segment(0, 3, 100), segment(5, 8, 100)], 90),
    ) as unknown as Record<string, never>;
  it("accepts and normalizes a valid document", () => {
    expect(parseSubjectTrack(valid())).toEqual(valid());
  });
  const observation = (d: SubjectTrackV1) => d.segments[0]!.observations[1]!;
  const cases: Record<string, (d: SubjectTrackV1) => unknown> = {
    "unknown version": (d) => Object.assign(d, { schemaVersion: "1.1.0" }),
    "unknown field": (d) => Object.assign(d, { url: "https://example.com" }),
    "bad hash": (d) => (d.sourceSha256 = "A".repeat(64)),
    "hash with newline": (d) => (d.sourceSha256 = "a".repeat(64) + "\n"),
    "bad asset": (d) => (d.assetId = "../x"),
    "long producer name": (d) => (d.producer.name = "x".repeat(129)),
    "long producer version": (d) => (d.producer.version = "x".repeat(129)),
    "fractional width": (d) => (d.width = 1920.5),
    "huge height": (d) => (d.height = 1e9),
    "endless source": (d) => (d.sourceDurationUs = "9999999999999999"),
    "numeric time": (d) => Object.assign(observation(d), { atUs: 5 }),
    "NaN position": (d) => (observation(d).x = NaN),
    "infinite position": (d) => (observation(d).y = Infinity),
    "negative position": (d) => (observation(d).x = -1),
    "empty box": (d) => (observation(d).width = 0),
    "flat box": (d) => (observation(d).height = 0),
    "box outside, right": (d) => (observation(d).x = 1900),
    "box outside, bottom": (d) => (observation(d).y = 1000),
    "confidence above 1": (d) => (observation(d).confidence = 1.1),
    "unordered observations": (d) => (observation(d).atUs = "0"),
    "observation after its segment": (d) => (observation(d).atUs = "2000000"),
    "observation before its segment": (d) => (d.segments[1]!.observations[0]!.atUs = "0"),
    "empty segment": (d) => (d.segments[0]!.observations = []),
    "reversed segment": (d) => (d.segments[1]!.endUs = d.segments[1]!.startUs),
    "overlapping segments": (d) => (d.segments[1]!.startUs = "0"),
    "segment after the source": (d) => (d.segments[1]!.endUs = "99999999"),
    "too many segments": (d) => (d.segments = Array(4097).fill(d.segments[0]) as SubjectSegment[]),
    "too many observations": (d) =>
      (d.segments[0]!.observations = Array(MAX_SUBJECT_OBSERVATIONS + 1).fill(
        d.segments[0]!.observations[0],
      ) as SubjectSegment["observations"]),
  };
  for (const [name, change] of Object.entries(cases))
    it(`rejects: ${name}`, () => {
      const d = valid() as unknown as SubjectTrackV1;
      change(d);
      expect(() => parseSubjectTrack(d)).toThrow();
    });
});

describe("US-310 crop path documents", () => {
  const path = (): ReframeV1 => ({
    schemaVersion: "1.0.0",
    aspect: "9:16",
    source: { ...HD },
    segments: [
      {
        startUs: "0",
        endUs: "1000000",
        layout: "track",
        keyframes: [
          { atUs: "0", x: 0, y: 0 },
          { atUs: "1000000", x: 100, y: 0 },
        ],
      },
      { startUs: "1000000", endUs: "2000000", layout: "blur", keyframes: [] },
    ],
  });
  it("interpolates between keyframes and holds the first and the last", () => {
    const p = path();
    p.segments[0]!.keyframes[0]!.atUs = "500000";
    expect([0, 500000, 750000, 1000000].map((t) => reframeAt(p, t).x)).toEqual([0, 0, 50, 0]);
    expect(reframeAt(p, 5000000).layout).toBe("blur");
  });
  const cases: Record<string, (p: ReframeV1) => unknown> = {
    version: (p) => Object.assign(p, { schemaVersion: "2.0.0" }),
    aspect: (p) => Object.assign(p, { aspect: "4:3" }),
    "inherited aspect": (p) => Object.assign(p, { aspect: "toString" }),
    "missing source": (p) => delete p.source,
    "no segments": (p) => (p.segments = []),
    "gap between segments": (p) => (p.segments[1]!.startUs = "1000001"),
    "empty segment": (p) => (p.segments[1]!.endUs = "1000000"),
    layout: (p) => Object.assign(p.segments[1]!, { layout: "zoom" }),
    "track without keyframes": (p) => (p.segments[0]!.keyframes = []),
    "keyframes without track": (p) => (p.segments[0]!.layout = "center"),
    "window right of the picture": (p) => (p.segments[0]!.keyframes[1]!.x = 1313),
    "window below the picture": (p) => (p.segments[0]!.keyframes[1]!.y = 1),
    "NaN window": (p) => (p.segments[0]!.keyframes[1]!.x = NaN),
    "unordered keyframes": (p) => (p.segments[0]!.keyframes[1]!.atUs = "0"),
    "keyframe after its segment": (p) => (p.segments[0]!.keyframes[1]!.atUs = "1000001"),
    "too many points": (p) =>
      (p.segments[0]!.keyframes = Array.from({ length: 2000 }, (_, i) => ({
        atUs: String(i),
        x: 0,
        y: 0,
      }))),
  };
  for (const [name, change] of Object.entries(cases))
    it(`rejects: ${name}`, () => {
      const p = path();
      expect(restoreReframe(p)).toEqual(p);
      change(p);
      expect(() => restoreReframe(p)).toThrow();
    });
  it("slices without changing the visible path", () => {
    const { track } = person((t) => 960 + 550 * Math.sin(0.9 * t), 300),
      whole = plan(track, 300),
      part = sliceReframe(whole, 3000000n, 5000000n);
    expect(part.segments[0]!.keyframes.length).toBeLessThan(
      whole.segments[0]!.keyframes.length / 2,
    );
    for (let t = 3000000; t < 5000000; t += 12345)
      expect(reframeAt(part, t)).toEqual(reframeAt(whole, t));
    expect(restoreReframe(part)).toEqual(part);
    const early = path();
    early.segments[0]!.keyframes = [{ atUs: "900000", x: 5, y: 0 }];
    expect(sliceReframe(early, 0n, 100000n).segments).toEqual([early.segments[0]]);
  });
});

describe("US-310 reframing as an undoable edit", () => {
  const timeline = () =>
    new Timeline(id(1), id(2), "0", {
      composition: { ...HD, frameRate: rate, durationUs: 20000000n },
      sources: [{ id: id(4), kind: "video", durationUs: "10000000" }],
      tracks: [
        new Track(id(3), id(1), "video", [
          new Clip(id(5), id(3), "0", "10000000", {
            sourceId: id(4),
            effects: [new Effect(id(6), id(5), "opacity", 0.5)],
          }),
        ]),
        new Track(id(7), id(1), "audio", [
          new Clip(id(8), id(7), "0", "10000000", { kind: "audio", sourceId: id(4) }),
        ]),
      ],
    });
  const pathOf = () => plan(person((t) => 960 + 550 * Math.sin(0.9 * t), 300).track, 300);
  const reframe = (n = 20, change: object = {}) =>
    ReframeTimeline(id(n), id(1), {
      aspect: "9:16",
      clips: [{ clipId: id(5), effectId: id(n + 100), reframe: pathOf() }],
      ...change,
    });
  const windowAt = (t: Timeline, timeUs: bigint) => {
    const clip = t.tracks[0]!.clips.find(
      (c) => c.timelineStartUs <= timeUs && timeUs < c.timelineEndUs,
    )!;
    const source = Number(clip.inPoint + timeUs - clip.timelineStartUs);
    return reframeAt(clip.effects.find((e) => e.reframe)!.reframe!, source);
  };
  it("stores the path on the clip, sets the composition and undoes both", () => {
    const before = timeline(),
      bus = new CommandBus(before);
    bus.apply(reframe());
    expect(bus.timeline.composition).toMatchObject(REFRAME_ASPECTS["9:16"]);
    expect(bus.timeline.tracks[0]!.clips[0]!.effects.map((e) => e.kind)).toEqual([
      "opacity",
      "reframe",
    ]);
    expect(bus.timeline.tracks[1]!.clips[0]!.effects).toEqual([]);
    expect(Object.isFrozen(bus.timeline.tracks[0]!.clips[0]!.effects[1]!.reframe!.segments)).toBe(
      true,
    );
    const reframed = bus.timeline.toSnapshot();
    expect(bus.undo().toSnapshot()).toEqual(before.toSnapshot());
    expect(bus.redo().toSnapshot()).toEqual(reframed);
    // A second reframing replaces the first path instead of adding one.
    const landscape = planReframe({
      track: null,
      inPoint: 0n,
      outPoint: 10000000n,
      aspect: "16:9",
      frameRate: rate,
      noSubject: "blur",
    });
    bus.apply(
      reframe(21, {
        aspect: "16:9",
        clips: [{ clipId: id(5), effectId: id(121), reframe: landscape }],
      }),
    );
    expect(bus.timeline.tracks[0]!.clips[0]!.effects.map((e) => e.id)).toEqual([id(6), id(121)]);
    expect(bus.timeline.composition).toMatchObject(HD);
    expect(replay(before, bus.commandLog()).toSnapshot()).toEqual(bus.timeline.toSnapshot());
    expect(CommandBus.restoreHistory(bus.serializeHistory()).timeline.toSnapshot()).toEqual(
      bus.timeline.toSnapshot(),
    );
  });
  it("keeps showing the same picture after trim, split, move and ripple delete", () => {
    const start = applyCommand(timeline(), reframe()).timeline;
    const trimmed = applyCommand(
      start,
      TrimClip(id(30), id(1), { clipId: id(5), startUs: "1000000", endUs: "9000000" }),
    ).timeline;
    const split = applyCommand(
      trimmed,
      SplitClip(id(31), id(1), {
        clipId: id(5),
        atUs: "4000000",
        rightClipId: id(40),
        rightEffectIds: [id(41), id(42)],
      }),
    ).timeline;
    expect(split.tracks[0]!.clips[1]!.effects.map((e) => e.id)).toEqual([id(41), id(42)]);
    for (let t = 1000000n; t < 9000000n; t += 70001n)
      expect(windowAt(split, t)).toEqual(windowAt(start, t));
    const rippled = applyCommand(
      split,
      DeleteRange(id(32), id(1), {
        startUs: "5000000",
        endUs: "6000000",
        fragments: [
          { clipId: id(40), rightClipId: id(43), rightEffectIds: [id(44), id(45)] },
          { clipId: id(8), rightClipId: id(46), rightEffectIds: [] },
        ],
      }),
    ).timeline;
    expect(windowAt(rippled, 5000000n)).toEqual(windowAt(start, 6000000n));
    const moved = applyCommand(
      start,
      MoveClip(id(33), id(1), { clipId: id(5), trackId: id(3), startUs: "2000000" }),
    ).timeline;
    expect(windowAt(moved, 5000000n)).toEqual(windowAt(start, 3000000n));
  });
  it("declares version 1.3.0 and rejects the path under every older version", () => {
    const applied = applyCommand(timeline(), reframe()),
      bus = new CommandBus(timeline());
    bus.apply(reframe());
    expect(applied.command.schemaVersion).toBe(4);
    expect(applied.inverse.schemaVersion).toBe("1.3.0");
    expect(bus.commandLog().schemaVersion).toBe("1.3.0");
    const history = JSON.parse(bus.serializeHistory()) as { schemaVersion: unknown };
    expect(history.schemaVersion).toBe("1.3.0");
    for (const schemaVersion of [1, "1.1.0", "1.2.0", "9.9.9"]) {
      expect(() => applyInverse(applied.timeline, { ...applied.inverse, schemaVersion })).toThrow();
      expect(() => parseCommandLog({ ...bus.commandLog(), schemaVersion })).toThrow();
      expect(() => CommandBus.restoreHistory({ ...history, schemaVersion })).toThrow();
    }
    // An edit without a path keeps the oldest version.
    const trim = TrimClip(id(30), id(1), { clipId: id(5), startUs: "0", endUs: "1000000" });
    expect(applyCommand(timeline(), trim).inverse.schemaVersion).toBe(1);
  });
  it("rejects malformed and incomplete reframing", () => {
    const clip = { clipId: id(5), effectId: id(120), reframe: pathOf() };
    for (const change of [
      { clips: [] },
      { clips: [clip, clip] },
      { aspect: "1:1" },
      { aspect: "2:1" },
      { clips: [{ ...clip, reframe: { ...pathOf(), url: "x" } }] },
    ])
      expect(() => reframe(20, change)).toThrow();
    for (const schemaVersion of [1, 2, 3, 5])
      expect(() => parseCommand({ ...reframe(), schemaVersion })).toThrow(/version/);
    for (const clips of [
      [{ ...clip, clipId: id(99) }],
      [clip, { ...clip, clipId: id(8) }],
      // The path ends before the clip does.
      [{ ...clip, reframe: sliceReframe(plan(null, 150), 0n, 1n) }],
    ])
      expect(() => applyCommand(timeline(), reframe(20, { clips }))).toThrow();
  });
  it("allows a path only on one picture clip, in its own ratio, and never through InsertClip", () => {
    const effect = (n: number, clip = 5) => new Effect(id(n), id(clip), "reframe", plan(null, 300));
    const place = (options: object) =>
      new Clip(id(5), id(3), "0", "10000000", { sourceId: id(4), ...options });
    expect(() => place({ effects: [effect(50), effect(51)] })).toThrow(/one reframe path/);
    expect(() => place({ kind: "audio", effects: [effect(50)] })).toThrow(/one reframe path/);
    const clip = place({ effects: [effect(50)] });
    expect(() => InsertClip(id(60), id(1), { clip: clip.toSnapshot() })).toThrow(/ReframeTimeline/);
    const make = (width: number, clips: Clip[]) =>
      new Timeline(id(1), id(2), "0", {
        composition: { width, height: 1920, frameRate: rate, durationUs: 100000000n },
        sources: [{ id: id(4), kind: "video", durationUs: "10000000" }],
        tracks: [new Track(id(3), id(1), "video", clips)],
      });
    expect(make(1080, [clip]).tracks).toHaveLength(1);
    expect(() => make(1920, [clip])).toThrow(/composition/);
    const keyframes = Array.from({ length: 1999 }, (_, i) => ({ atUs: String(i), x: 0, y: 0 })),
      heavy = {
        ...pathOf(),
        segments: [{ startUs: "0", endUs: "10000000", layout: "track", keyframes }],
      };
    const many = (count: number) =>
      Array.from(
        { length: count },
        (_, i) =>
          new Clip(id(70 + i), id(3), "0", "10000000", {
            sourceId: id(4),
            timelineStartUs: String(i * 10000000),
            effects: [new Effect(id(80 + i), id(70 + i), "reframe", heavy as ReframeV1)],
          }),
      );
    expect(make(1080, many(4)).tracks[0]!.clips).toHaveLength(4);
    expect(() => make(1080, many(5))).toThrow(/bound/);
  });
});
