import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { frameRate, frameTime, snapToFrame } from "../../kernel/time.js";
import { faceCriticalRanges, type FaceObservation } from "./broll-faces.js";
import {
  BROLL_DENSITIES,
  MAX_BROLL_MOMENTS,
  brollMoments,
  placeBroll,
  shownRange,
  type BrollFootage,
  type BrollMoment,
  type BrollTarget,
} from "./broll-placement.js";
import { BROLL_LIMITS, restoreBroll } from "./broll.js";
import {
  AddBroll,
  AddComponent,
  CommandBus,
  DeleteRange,
  InsertClip,
  MoveClip,
  TrimClip,
  applyCommand,
  applyInverse,
  parseCommand,
  replay,
  type BrollClip,
  type EditCommand,
} from "./commands.js";
import type { HighlightWord } from "./highlights.js";
import {
  Clip,
  Timeline,
  Track,
  timelineVersion,
  type SourceSnapshot,
  type TimelineSnapshot,
} from "./timeline.js";
import { zoomAt } from "./zoom.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const rate = frameRate(30n, 1n);
const S = 1_000_000n;
const LENGTH = 60n * S;
const TRACK = 700;

/** Words of 300 ms, 100 ms apart, from `at` on. */
const say = (at: number, text: string): HighlightWord[] =>
  text.split(" ").map((word, i) => ({
    text: word,
    startUs: BigInt(Math.round(at * 1e6)) + BigInt(i) * 400_000n,
    endUs: BigInt(Math.round(at * 1e6)) + BigInt(i) * 400_000n + 300_000n,
  }));
const target: BrollTarget = {
  width: 1080,
  height: 1920,
  frameRate: rate,
  durationUs: LENGTH,
  identify: (index, part) => id(1000 + index * 10 + ["clip", "reframe", "zoom"].indexOf(part)),
};
const video = (n: number, change: Partial<BrollFootage> = {}): BrollFootage => ({
  assetId: id(500 + n),
  kind: "video",
  durationUs: 4n * S,
  width: 720,
  height: 1280,
  byteSize: 1000n,
  ...change,
});
const picture = (n: number) => video(n, { kind: "image", durationUs: null });
const moment = (start: number, end: number): BrollMoment => ({
  startUs: BigInt(start) * S,
  endUs: BigInt(end) * S,
  query: "deep blue ocean",
});
const starts = (placed: ReturnType<typeof placeBroll>) =>
  placed.map((p) => Number(p.clip.timelineStartUs) / 1e6);

describe("US-413 moments for B-roll", () => {
  const story = [
    ...say(0.5, "This is the only thing you need."),
    ...say(10, "We were sailing across the deep blue ocean."),
    ...say(20, "And then, well, it was just like that."),
    ...say(30, "The ocean has waves and sharks."),
  ];
  it("takes the phrases that name something, and says it without filler words", () => {
    const { hookEndUs, moments } = brollMoments(story, target, []);
    expect(hookEndUs).toBe(3_500_000n);
    expect(moments).toEqual([
      { startUs: 10n * S, endUs: 14n * S, query: "sailing across deep blue ocean" },
      { startUs: 30n * S, endUs: 34n * S, query: "ocean waves sharks" },
    ]);
  });
  it("reads Arabic with its marks and spellings", () => {
    const { moments } = brollMoments(
      [...say(0, "أهلا بكم."), ...say(8, "وفي الآخر كُنَّا على شاطئ البَحْر الأزرق،")],
      target,
      [],
    );
    expect(moments.map((m) => m.query)).toEqual(["الآخر كُنَّا شاطئ البَحْر الأزرق"]);
  });
  it("protects three seconds of speech after a silent start, and the whole first phrase", () => {
    expect(brollMoments(say(4, "Ocean waves."), target, []).hookEndUs).toBe(7n * S);
    const long = brollMoments(
      say(0, "deep blue ocean waves with sharks and whales under dark clouds"),
      target,
      [],
    );
    expect(long.hookEndUs).toBe(4_300_000n);
    expect(long.moments).toEqual([]);
    expect(brollMoments([], target, [])).toEqual({ hookEndUs: 3n * S, moments: [] });
  });
  it("starts a phrase that the hook runs into only behind the hook", () => {
    const { moments } = brollMoments(
      [...say(0, "Look."), ...say(1.5, "deep blue ocean waves with sharks and whales")],
      target,
      [],
    );
    expect(moments).toMatchObject([{ startUs: 3n * S, endUs: 7n * S }]);
  });
  it("splits a long sentence, and ends a phrase at a pause", () => {
    const words = [
      ...say(0, "Hello."),
      ...say(5, Array.from({ length: 30 }, (_, i) => `mountain${"abcdef"[i % 6]}`).join(" ")),
      ...say(20, "silver river"),
      ...say(22, "golden bridge"),
    ];
    expect(
      brollMoments(words, target, [])
        .moments.map((m) => m.startUs)
        .sort((a, b) => Number(a - b)),
    ).toEqual([5n * S, 11n * S, 20n * S, 22n * S]);
  });
  it("leaves blocked moments alone and uses what remains of a phrase", () => {
    const at = (from: number, to: number) =>
      brollMoments(story, target, [
        { startUs: BigInt(from * 1e6), endUs: BigInt(to * 1e6) },
      ]).moments.find((m) => m.startUs >= 9n * S && m.startUs < 20n * S);
    expect(at(12.5, 13)).toMatchObject({ startUs: 10n * S, endUs: 12_500_000n });
    expect(at(9, 11)).toMatchObject({ startUs: 11n * S, endUs: 14n * S });
    // Too short on either side, and behind the phrase there is nothing left to support.
    expect(at(11, 12.5)).toBeUndefined();
    expect(at(9, 14)).toBeUndefined();
    expect(at(40, 41)).toMatchObject({ startUs: 10n * S, endUs: 14n * S });
  });
  it("keeps the last second, whole frames and a bound on the number", () => {
    const end = brollMoments(
      [...say(0, "Hello."), ...say(56.01, "deep blue ocean")],
      { ...target, frameRate: frameRate(24000n, 1001n) },
      [],
    ).moments[0]!;
    expect(end.endUs).toBeLessThanOrEqual(59n * S);
    for (const time of [end.startUs, end.endUs])
      expect(snapToFrame(time, frameRate(24000n, 1001n))).toBe(time);
    const many = Array.from({ length: 30 }, (_, i) => say(5 + i * 5, "silver river bridge")).flat();
    expect(
      brollMoments([...say(0, "Hello."), ...many], { ...target, durationUs: 200n * S }, []).moments,
    ).toHaveLength(MAX_BROLL_MOMENTS);
    expect(() => brollMoments([...say(5, "one two"), ...say(5.1, "three")], target, [])).toThrow(
      /must not overlap/,
    );
  });
});

describe("US-413 important faces", () => {
  const face = (at: number, height = 0.25, confidence = 0.9): FaceObservation => ({
    atUs: BigInt(Math.round(at * 1e6)),
    height,
    confidence,
  });
  const steady = (from: number, to: number, height = 0.25) =>
    Array.from({ length: Math.round((to - from) * 5) }, (_, i) => face(from + i / 5, height));
  it("protects a face that appears, and not one that stays", () => {
    expect(faceCriticalRanges(steady(2, 20))).toEqual([{ startUs: 1_750_000n, endUs: 3_500_000n }]);
    expect(faceCriticalRanges([...steady(0, 5), ...steady(8, 12)])).toEqual([
      { startUs: 0n, endUs: 1_500_000n },
      { startUs: 7_750_000n, endUs: 9_500_000n },
    ]);
    // A look away for less than a second is not an entrance.
    expect(faceCriticalRanges([...steady(0, 5), ...steady(5.5, 9)])).toHaveLength(1);
    expect(faceCriticalRanges([])).toEqual([]);
  });
  it("protects a close-up, judged against the usual size of the video", () => {
    expect(
      faceCriticalRanges([...steady(0, 10), ...steady(10, 12, 0.5), ...steady(12, 20)]),
    ).toEqual([
      { startUs: 0n, endUs: 1_500_000n },
      { startUs: 9_750_000n, endUs: 12_050_000n },
    ]);
    // A speaker who always fills the frame has no special moment.
    expect(faceCriticalRanges(steady(0, 20, 0.6))).toHaveLength(1);
  });
  it("ignores weak detections and the order of its input", () => {
    expect(faceCriticalRanges([face(3, 0.9, 0.4)])).toEqual([]);
    const all = [...steady(0, 5), ...steady(8, 12, 0.5)];
    expect(faceCriticalRanges([...all].reverse())).toEqual(faceCriticalRanges(all));
  });
  it("moves a source range to where a clip shows it", () => {
    const clip = { inPoint: 10n * S, outPoint: 20n * S, timelineStartUs: 3n * S };
    expect(shownRange({ startUs: 5n * S, endUs: 12n * S }, clip)).toEqual({
      startUs: 3n * S,
      endUs: 5n * S,
    });
    expect(shownRange({ startUs: 5n * S, endUs: 10n * S }, clip)).toBeNull();
  });
});

describe("US-413 placement", () => {
  const place = (
    moments: BrollMoment[],
    found: BrollFootage[][],
    density: "light" | "full" = "full",
    maxBytes = 1_000_000n,
    change: Partial<BrollTarget> = {},
  ) => placeBroll(moments, found, density, { ...target, ...change }, maxBytes);
  it("shows the middle of the footage and fills the frame with it", () => {
    const [first] = place([moment(10, 13)], [[video(1)]]);
    expect(first!.clip).toEqual({
      clipId: id(1000),
      sourceId: id(501),
      inPoint: "500000",
      outPoint: "3500000",
      timelineStartUs: "10000000",
      reframe: {
        effectId: id(1001),
        reframe: {
          schemaVersion: "1.0.0",
          aspect: "9:16",
          segments: [{ startUs: "500000", endUs: "3500000", layout: "center", keyframes: [] }],
        },
      },
      zoom: null,
    });
    expect(
      place([moment(10, 13)], [[video(1)]], "full", 1n << 40n, { width: 1000 })[0]!.clip.reframe,
    ).toBeNull();
  });
  it("moves a still picture for the whole time that it is shown", () => {
    const { clip } = place([moment(10, 14)], [[picture(1)]])[0]!,
      zoom = clip.zoom!.zoom,
      scale = (at: number) => zoomAt(zoom, at)?.scale ?? 1;
    expect([clip.inPoint, clip.outPoint]).toEqual(["0", "4000000"]);
    const steps = [0, 1e6, 2e6, 3e6, 3_999_999].map(scale);
    expect(steps[0]).toBe(1);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!).toBeGreaterThan(steps[i - 1]!);
    expect(steps.at(-1)!).toBeCloseTo(1.12, 2);
  });
  it("prefers the shape of the frame, and never shows an asset twice", () => {
    const wide = video(1, { width: 1280, height: 720 });
    const placed = place(
      [moment(10, 13), moment(20, 23)],
      [
        [wide, video(2)],
        [video(2), wide],
      ],
    );
    expect(placed.map((p) => p.footage.assetId)).toEqual([id(502), id(501)]);
    expect(place([moment(10, 13), moment(20, 23)], [[video(2)], [video(2)]])).toHaveLength(1);
    expect(place([moment(10, 13)], [])).toEqual([]);
  });
  it("serves the most useful moment first and answers in the order of the video", () => {
    const found = [[video(1)], [video(2)], [video(3)]];
    // The second one is too close to the first, which counts for more.
    expect(starts(place([moment(20, 23), moment(24, 27), moment(5, 8)], found))).toEqual([5, 20]);
  });
  it("keeps to the share, the distance and the number of its density", () => {
    const moments = Array.from({ length: 12 }, (_, i) => moment(5 + i * 7, 9 + i * 7)),
      found = moments.map((_, i) => [video(i)]);
    for (const density of ["light", "full"] as const) {
      const { sharePercent, gapUs, maxClips } = BROLL_DENSITIES[density];
      for (const durationUs of [40n * S, 100n * S]) {
        const clips = place(moments, found, density, 1_000_000n, { durationUs }).map((p) => p.clip),
          range = clips.map((c) => {
            const start = BigInt(c.timelineStartUs);
            return { start, end: start + BigInt(c.outPoint) - BigInt(c.inPoint) };
          });
        expect(clips.length).toBeGreaterThan(0);
        expect(clips.length).toBeLessThanOrEqual(maxClips);
        expect(range.reduce((sum, r) => sum + r.end - r.start, 0n) * 100n).toBeLessThanOrEqual(
          durationUs * sharePercent,
        );
        range
          .slice(1)
          .forEach((r, i) => expect(r.start - range[i]!.end).toBeGreaterThanOrEqual(gapUs));
      }
    }
  });
  it("passes over footage that is too short or too large", () => {
    const short = video(1, { durationUs: 1_900_000n }),
      large = video(2, { byteSize: 600_000n });
    expect(place([moment(10, 13)], [[short, video(3)]])[0]!.footage.assetId).toBe(id(503));
    expect(
      place([moment(10, 13), moment(20, 23)], [[large], [video(4, { byteSize: 600_000n })]]),
    ).toHaveLength(1);
    // Footage that is a little short still fits on whole frames.
    const { clip } = place([moment(10, 14)], [[video(5, { durationUs: 2_510_000n })]])[0]!;
    expect(BigInt(clip.outPoint) - BigInt(clip.inPoint)).toBe(2_500_000n);
  });
});

const source = (n: number, kind: "video" | "image" = "video"): SourceSnapshot => ({
  id: id(n),
  kind,
  durationUs: "4000000",
});
const talk = (extra: Track[] = []) =>
  new Timeline(id(1), id(2), "0", {
    composition: { width: 1080, height: 1920, frameRate: rate, durationUs: LENGTH },
    sources: [{ id: id(3), kind: "video", durationUs: String(LENGTH) }, source(90)],
    tracks: [
      new Track(id(10), id(1), "video", [
        new Clip(id(11), id(10), 0n, LENGTH, { sourceId: id(3) }),
      ]),
      ...extra,
      new Track(id(12), id(1), "graphics"),
    ],
  });
const clipAt = (n: number, start: number, length = 3, change: Partial<BrollClip> = {}) => ({
  clipId: id(800 + n),
  sourceId: id(500 + n),
  inPoint: "0",
  outPoint: String(Math.round(length * 1e6)),
  timelineStartUs: String(start * 1e6),
  reframe: null,
  zoom: null,
  ...change,
});
const payload = (clips: BrollClip[], hook = 3, track = TRACK) => ({
  broll: { schemaVersion: "1.0.0" as const, trackId: id(track), hookEndUs: String(hook * 1e6) },
  sources: [...new Set(clips.map((c) => c.sourceId))].map((s) => ({ ...source(0), id: s })),
  clips,
});
const insert = (clips = [clipAt(1, 5), clipAt(2, 20)], n = 900) =>
  AddBroll(id(n), id(1), payload(clips));
const overlay = (timeline: Timeline) => timeline.tracks.find((t) => t.id === id(TRACK));

describe("US-413 AddBroll", () => {
  it("adds one overlay track above the pictures, without sound", () => {
    const { timeline, inverse } = applyCommand(talk(), insert());
    expect(timeline.tracks.map((t) => t.kind)).toEqual(["video", "overlay", "graphics"]);
    expect(overlay(timeline)!.clips.map((c) => [c.timelineStartUs, c.volumeDb])).toEqual([
      [5n * S, -60],
      [20n * S, -60],
    ]);
    expect(timeline.sources.map((s) => s.id)).toContain(id(501));
    expect(timeline.composition.durationUs).toBe(LENGTH);
    expect(inverse.schemaVersion).toBe("1.8.0");
    expect(applyInverse(timeline, inverse).toSnapshot()).toEqual(talk().toSnapshot());
    expect(Timeline.restore(timeline.toSnapshot()).toSnapshot()).toEqual(timeline.toSnapshot());
  });
  it("is command 9 in 1.8.0 documents, and replays", () => {
    const bus = new CommandBus(talk());
    bus.apply(insert());
    expect(bus.commandLog().schemaVersion).toBe("1.8.0");
    expect(insert().schemaVersion).toBe(9);
    expect(replay(talk(), bus.commandLog()).toSnapshot()).toEqual(bus.timeline.toSnapshot());
    expect(() => parseCommand({ ...insert(), schemaVersion: 8 })).toThrow();
  });
  it("stays below a component, whichever comes first, and each goes without the other", () => {
    const title = AddComponent(id(950), id(1), {
      component: { id: id(951), name: "title", version: "1.0.0", props: { text: "Ocean" } },
      clipId: id(952),
      trackId: id(953),
      startUs: "5000000",
      endUs: "7000000",
    });
    const titled = applyCommand(talk(), title).timeline;
    expect(timelineVersion(titled)).toBe("1.7.0");
    const after = applyCommand(titled, insert()).timeline,
      before = applyCommand(applyCommand(talk(), insert()).timeline, title).timeline;
    expect(after.toSnapshot()).toEqual(before.toSnapshot());
    expect(timelineVersion(after)).toBe("1.8.0");
    expect(after.tracks.map((t) => t.kind)).toEqual(["video", "overlay", "graphics", "graphics"]);
    // The cut of all B-roll leaves no trace of it, and the timeline is a 1.7.0 document again.
    const none = applyCommand(
      applyCommand(titled, insert([clipAt(1, 20)])).timeline,
      DeleteRange(id(954), id(1), {
        startUs: "19000000",
        endUs: "24000000",
        fragments: [{ clipId: id(11), rightClipId: id(955), rightEffectIds: [] }],
      }),
    ).timeline;
    expect([none.brollV1, none.componentsV1.length, timelineVersion(none)]).toEqual([
      null,
      1,
      "1.7.0",
    ]);
  });
  it("replaces earlier B-roll and its sources, and keeps a source that others use", () => {
    const first = applyCommand(talk(), insert()).timeline,
      again = applyCommand(
        first,
        AddBroll(id(901), id(1), {
          ...payload([clipAt(3, 8, 3, { sourceId: id(90) })], 3, 701),
          sources: [source(90)],
        }),
      ).timeline;
    expect(again.tracks.filter((t) => t.kind === "overlay").map((t) => t.id)).toEqual([id(701)]);
    expect(again.sources.map((s) => s.id)).toEqual([id(3), id(90)]);
    expect(() =>
      applyCommand(
        talk(),
        AddBroll(id(901), id(1), {
          ...payload([clipAt(3, 8, 3, { sourceId: id(90) })]),
          sources: [{ ...source(90), durationUs: "5000000" }],
        }),
      ),
    ).toThrow(/differs/);
  });
  it.each([
    ["a clip in the hook", payload([clipAt(1, 2.9)]), /hook/],
    ["a longer hook", payload([clipAt(1, 5)], 6), /hook/],
    ["a hook below three seconds", payload([clipAt(1, 5)], 2), /three seconds/],
    ["a short clip", payload([clipAt(1, 5, 1.9)]), /two to four/],
    ["a long clip", payload([clipAt(1, 5, 4.1)]), /two to four/],
    ["no clip", payload([]), /nonempty/],
    [
      "too many clips",
      payload(Array.from({ length: 9 }, (_, i) => clipAt(i, 5 + i * 5))),
      /bounded/,
    ],
    [
      "a source too many",
      { ...payload([clipAt(1, 5)]), sources: [source(501), source(9)] },
      /exact/,
    ],
    ["a missing source", { ...payload([clipAt(1, 5)]), sources: [source(9)] }, /exact/],
    [
      "a sound",
      { ...payload([clipAt(1, 5)]), sources: [{ ...source(501), kind: "audio" as const }] },
      /picture/,
    ],
    [
      "a still picture that does not move",
      { ...payload([clipAt(1, 5)]), sources: [source(501, "image")] },
      /move/,
    ],
    ["another version", { ...payload([clipAt(1, 5)]), broll: { schemaVersion: "2.0.0" } }, /./],
  ])("refuses %s", (_, value, message) => {
    expect(() => AddBroll(id(900), id(1), value as never)).toThrow(message);
  });
  it("carries what placement decides, with crop path and move", () => {
    const placed = placeBroll(
        [moment(5, 8), moment(20, 23)],
        [[video(1)], [picture(2)]],
        "full",
        target,
        1n << 20n,
      ),
      { timeline } = applyCommand(
        talk(),
        AddBroll(id(900), id(1), {
          broll: payload([]).broll,
          sources: [source(501), source(502, "image")],
          clips: placed.map((p) => p.clip),
        }),
      );
    expect(overlay(timeline)!.clips.map((c) => c.effects.map((e) => e.kind))).toEqual([
      ["reframe"],
      ["reframe", "zoom"],
    ]);
  });
});

describe("US-413 later edits", () => {
  const edited = (...commands: EditCommand[]) =>
    commands.reduce(
      (timeline, command) => applyCommand(timeline, command).timeline,
      applyCommand(talk(), insert()).timeline,
    );
  /** A cut names an ID for the right part of each clip that it splits. */
  const cut = (n: number, start: number, end: number) => {
    const inside = (at: number, length: number) => at < start && at + length > end;
    return DeleteRange(id(n), id(1), {
      startUs: String(Math.round(start * 1e6)),
      endUs: String(Math.round(end * 1e6)),
      fragments: [
        ...(inside(0, 60) ? [11] : []),
        ...(inside(5, 3) ? [801] : []),
        ...(inside(20, 3) ? [802] : []),
      ].map((clip) => ({
        clipId: id(clip),
        rightClipId: id(clip + 5000),
        rightEffectIds: [],
      })),
    });
  };
  it("cannot move B-roll over the hook, off its track, or insert more into the hook", () => {
    const move = (trackId: string, startUs: string) =>
      edited(MoveClip(id(950), id(1), { clipId: id(801), trackId, startUs }));
    expect(() => move(id(TRACK), "2000000")).toThrow(/hook/);
    expect(() => move(id(10), "5000000")).toThrow(/own track/);
    expect(overlay(move(id(TRACK), "9000000"))!.clips[0]!.timelineStartUs).toBe(9n * S);
    const clip = new Clip(id(890), id(TRACK), 0n, S, {
      kind: "overlay",
      sourceId: id(501),
    }).toSnapshot();
    expect(() => edited(InsertClip(id(950), id(1), { clip }))).toThrow(/hook/);
    expect(
      overlay(
        edited(TrimClip(id(950), id(1), { clipId: id(801), startUs: "6000000", endUs: "7000000" })),
      )!.clips[0]!.durationUs,
    ).toBe(S);
  });
  it("crops what a cut moves over the hook, and removes what is left too short", () => {
    const cropped = edited(cut(950, 0, 3));
    expect(
      overlay(cropped)!.clips.map((c) => [c.timelineStartUs, c.inPoint, c.durationUs]),
    ).toEqual([
      [3n * S, S, 2n * S],
      [17n * S, 0n, 3n * S],
    ]);
    const removed = edited(cut(950, 0, 4.5));
    expect(overlay(removed)!.clips).toHaveLength(1);
    expect(removed.sources.map((s) => s.id)).not.toContain(id(501));
    const none = edited(cut(950, 0, 22));
    expect([none.brollV1, overlay(none)]).toEqual([null, undefined]);
  });
  it("never lets a cut put B-roll over the hook, and undo brings it back", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1500 }),
        fc.integer({ min: 1, max: 280 }),
        (from, length) => {
          const start = Number(frameTime(BigInt(from), rate)) / 1e6,
            end = Number(frameTime(BigInt(from + length), rate)) / 1e6,
            before = applyCommand(talk(), insert()).timeline,
            { timeline, inverse } = applyCommand(before, cut(950, start, end));
          for (const clip of overlay(timeline)?.clips ?? []) {
            expect(clip.timelineStartUs).toBeGreaterThanOrEqual(BROLL_LIMITS.hookUs);
            expect(clip.durationUs).toBeGreaterThanOrEqual(BROLL_LIMITS.minKeptUs);
          }
          expect(applyInverse(timeline, inverse).toSnapshot()).toEqual(before.toSnapshot());
        },
      ),
      { numRuns: 60 },
    );
  });
  it("refuses a stored timeline whose B-roll breaks the rules", () => {
    const stored = (change: (s: TimelineSnapshot) => void) => {
      const s = applyCommand(talk(), insert()).timeline.toSnapshot();
      change(s);
      return () => Timeline.restore(s);
    };
    expect(stored((s) => (s.brollV1!.hookEndUs = "5000001"))).toThrow(/hook/);
    expect(stored((s) => (s.brollV1!.trackId = id(10)))).toThrow(/own overlay track/);
    expect(stored((s) => (s.brollV1!.trackId = id(999)))).toThrow(/own overlay track/);
    expect(stored((s) => (s.tracks[1]!.clips = []))).toThrow(/own overlay track/);
    expect(() =>
      restoreBroll({ schemaVersion: "2", trackId: id(1), hookEndUs: "3000000" }),
    ).toThrow(/version/);
  });
});
