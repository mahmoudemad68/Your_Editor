import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { frameRate, frameTime } from "../../kernel/time.js";
import {
  AddZoom,
  CommandBus,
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
import { planReframe } from "./reframe-path.js";
import { REFRAME_ASPECTS, reframeAt, type ReframeAspect, type ReframeV1 } from "./reframe.js";
import { proposeRangeRemoval } from "./range-removal-command.js";
import { parseSubjectTrack, type SubjectTrackV1 } from "./subject-track.js";
import { Clip, Effect, Timeline, Track } from "./timeline.js";
import { planZoom, subjectRegion, type ZoomPlanInput } from "./zoom-plan.js";
import {
  MAX_TIMELINE_ZOOMS,
  ZOOM_EASINGS,
  ZOOM_UNIT,
  easeZoom,
  restoreZoom,
  zoomAt,
  type ZoomEasing,
  type ZoomV1,
} from "./zoom.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const rate = frameRate(30n, 1n);
const HD = { width: 1920, height: 1080 };
const LENGTH = 10_000_000;

type Box = { at: number; x: number; y: number; width: number; height: number; confidence?: number };
const track = (segments: { start: number; end: number; boxes: Box[] }[]): SubjectTrackV1 =>
  parseSubjectTrack({
    schemaVersion: "1.0.0",
    assetId: id(4),
    sourceSha256: "a".repeat(64),
    sourceDurationUs: String(LENGTH),
    ...HD,
    producer: { name: "synthetic", version: "1.0.0" },
    segments: segments.map((s) => ({
      startUs: String(s.start),
      endUs: String(s.end),
      observations: s.boxes.map(({ at, confidence = 0.9, ...box }) => ({
        atUs: String(at),
        ...box,
        confidence,
      })),
    })),
  });
/** One head, 200x260, whose left edge moves in a straight line over the whole source. */
const head = (from: number, to = from, y = 200) =>
  track([
    {
      start: 0,
      end: LENGTH,
      boxes: [
        { at: 0, x: from, y, width: 200, height: 260 },
        { at: LENGTH, x: to, y, width: 200, height: 260 },
      ],
    },
  ]);
const reframe = (
  subject: SubjectTrackV1 | null,
  aspect: ReframeAspect = "9:16",
  noSubject: "center" | "blur" = "center",
) =>
  planReframe({
    track: subject,
    inPoint: 0n,
    outPoint: BigInt(LENGTH),
    aspect,
    frameRate: rate,
    noSubject,
  });
const plan = (change: Partial<ZoomPlanInput> = {}) =>
  planZoom({
    startUs: "2000000",
    endUs: "4000000",
    easeInUs: "500000",
    easeOutUs: "500000",
    easing: "ease-in-out",
    intensity: 1.5,
    track: null,
    reframe: null,
    composition: HD,
    point: null,
    ...change,
  });
const peak = (zoom: ZoomV1) => ZOOM_UNIT / zoom.window.size;

/** Visible part of the subject in output pixels, from first principles and not from the planner. */
function subjectOnScreen(
  subject: SubjectTrackV1,
  path: ReframeV1 | null,
  out: { width: number; height: number },
  time: number,
) {
  const segment = subject.segments.find((s) => time >= +s.startUs && time < +s.endUs),
    boxes = segment?.observations.filter((o) => o.confidence >= 0.5) ?? [];
  if (!boxes.length) return null;
  const after = boxes.findIndex((o) => +o.atUs > time),
    b = boxes[after < 0 ? boxes.length - 1 : after]!,
    a = after > 0 ? boxes[after - 1]! : b,
    share = a === b ? 0 : (time - +a.atUs) / (+b.atUs - +a.atUs),
    mix = (k: "x" | "y" | "width" | "height") => a[k] + (b[k] - a[k]) * share;
  const layout = path ? reframeAt(path, time) : null;
  let scale = Math.min(out.width / HD.width, out.height / HD.height),
    left = (out.width - HD.width * scale) / 2,
    top = (out.height - HD.height * scale) / 2;
  if (layout && layout.layout !== "blur") {
    scale = Math.max(out.width / HD.width, out.height / HD.height);
    left = layout.layout === "track" ? -layout.x * scale : (out.width - HD.width * scale) / 2;
    top = layout.layout === "track" ? -layout.y * scale : (out.height - HD.height * scale) / 2;
  }
  const clamp = (v: number, most: number) => Math.min(most, Math.max(0, v)),
    box = {
      left: clamp(left + mix("x") * scale, out.width),
      right: clamp(left + (mix("x") + mix("width")) * scale, out.width),
      top: clamp(top + mix("y") * scale, out.height),
      bottom: clamp(top + (mix("y") + mix("height")) * scale, out.height),
    };
  return box.left < box.right && box.top < box.bottom ? box : null;
}

/** Evenly spread, unlike fc.double, which mostly draws numbers next to the minimum. */
const uniform = (min: number, max: number) =>
  fc.integer({ min: 0, max: 100000 }).map((n) => min + ((max - min) * n) / 100000);

describe("US-311 easing", () => {
  it("has the documented curves", () => {
    const at = (easing: ZoomEasing) => [0, 0.25, 0.5, 0.75, 1].map((t) => easeZoom(easing, t));
    expect(at("linear")).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(at("ease-in")).toEqual([0, 0.015625, 0.125, 0.421875, 1]);
    expect(at("ease-out")).toEqual([0, 0.578125, 0.875, 0.984375, 1]);
    expect(at("ease-in-out")).toEqual([0, 0.0625, 0.5, 0.9375, 1]);
  });
  it("never overshoots and never goes back", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ZOOM_EASINGS),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (easing, a, b) => {
          const [low, high] = [Math.min(a, b), Math.max(a, b)].map((t) => easeZoom(easing, t));
          expect(low).toBeGreaterThanOrEqual(0);
          expect(high).toBeLessThanOrEqual(1);
          expect(high! - low!).toBeGreaterThanOrEqual(-1e-12);
        },
      ),
    );
  });
  it("drives the magnification at the start, middle and end, mirrored on the way out", () => {
    for (const easing of ZOOM_EASINGS) {
      const zoom = plan({ easing }),
        scale = (t: number) => zoomAt(zoom, t)?.scale;
      for (const share of [0, 0.1, 0.5, 0.9]) {
        const expected = 1 + (peak(zoom) - 1) * easeZoom(easing, share);
        expect(scale(2000000 + share * 500000)).toBeCloseTo(expected, 9);
        if (share) expect(scale(4000000 - share * 500000)).toBeCloseTo(expected, 9);
      }
      for (const t of [2500000, 3000000, 3500000]) expect(scale(t)).toBeCloseTo(1.5, 5);
      expect([scale(1999999), scale(4000000)]).toEqual([undefined, undefined]);
    }
  });
  it("cuts in and out without a move", () => {
    const zoom = plan({ easeInUs: "0", easeOutUs: "0" });
    expect(zoomAt(zoom, 1999999)).toBeNull();
    for (const t of [2000000, 3999999]) expect(zoomAt(zoom, t)!.scale).toBeCloseTo(1.5, 5);
    expect(zoomAt(zoom, 4000000)).toBeNull();
  });
});

describe("US-311 planning", () => {
  it("records the requested intensity and keeps the anchor in its place", () => {
    for (const [point, x, y] of [
      [null, 0.5, 0.5],
      [{ x: 0.25, y: 0.75 }, 0.25, 0.75],
      [{ x: 0, y: 1 }, 0, 1],
    ] as const) {
      const zoom = plan({ point, intensity: 2 });
      expect(zoom.intensity).toBe(2);
      expect(zoom.window.size).toBe(500000);
      for (const t of [2000001, 2200000, 2500000, 3900000]) {
        const view = zoomAt(zoom, t)!;
        expect((x - view.x) * view.scale).toBeCloseTo(x, 9);
        expect((y - view.y) * view.scale).toBeCloseTo(y, 9);
      }
    }
  });
  it("anchors at the subject, also inside a crop path", () => {
    // The center of the head is at 700/1920 and 330/1080 of the landscape frame.
    const plain = plan({ track: head(600) });
    expect(plain.window.x / (ZOOM_UNIT - plain.window.size)).toBeCloseTo(700 / 1920, 5);
    expect(plain.window.y / (ZOOM_UNIT - plain.window.size)).toBeCloseTo(330 / 1080, 5);
    // In the 607.5 px crop the same head is wider and near the middle.
    const composition = REFRAME_ASPECTS["9:16"],
      path = reframe(head(600)),
      cropped = plan({ track: head(600), reframe: path, composition });
    const middle = (700 - reframeAt(path, 3000000).x) / 607.5;
    expect(cropped.window.x / (ZOOM_UNIT - cropped.window.size)).toBeCloseTo(middle, 5);
    expect(peak(cropped)).toBeCloseTo(1.5, 5);
  });
  it("moves the window or weakens the zoom instead of cropping the subject", () => {
    // A point in the other corner: the window goes only as far as the head allows.
    const moved = plan({ track: head(1500), point: { x: 0, y: 0 }, intensity: 2 });
    expect(moved.window.size).toBe(500000);
    expect(moved.window.x + moved.window.size).toBe(Math.ceil((1700 / 1920 + 0.02) * ZOOM_UNIT));
    // In a 9:16 crop the head takes a third of the width, so 3x does not fit.
    const composition = REFRAME_ASPECTS["9:16"],
      weaker = plan({
        track: head(600),
        reframe: reframe(head(600)),
        composition,
        intensity: 3,
      });
    expect(weaker.intensity).toBe(3);
    expect(peak(weaker)).toBeCloseTo(1 / (200 / 607.5 + 0.04), 4);
  });
  it("holds still for a subject that moves, and gets weaker the farther it goes", () => {
    const strengths = [0, 1500, 3000, 4500, 6000].map((speed) => {
      // `speed` is the way in the ten seconds of the source; the zoom shows two of them.
      const track = parseSubjectTrack({
        ...head(0),
        segments: [
          {
            startUs: "2000000",
            endUs: "4000000",
            observations: [
              { atUs: "2000000", x: 300, y: 200, width: 200, height: 260, confidence: 0.9 },
              {
                atUs: "4000000",
                x: 300 + speed / 5,
                y: 200,
                width: 200,
                height: 260,
                confidence: 0.9,
              },
            ],
          },
        ],
      });
      return peak(plan({ track, intensity: 3 }));
    });
    expect(strengths[0]).toBeCloseTo(3, 4);
    for (let i = 1; i < strengths.length; i++)
      expect(strengths[i]!).toBeLessThan(strengths[i - 1]! + 1e-9);
    expect(strengths.at(-1)).toBeCloseTo(1 / (1400 / 1920 + 0.04), 4);
    // The crop path already follows this walk, so inside the crop the full zoom fits.
    const walking = head(300, 1500),
      inCrop = plan({
        track: walking,
        reframe: reframe(walking),
        composition: REFRAME_ASPECTS["9:16"],
      });
    expect(peak(inCrop)).toBeCloseTo(1.5, 1);
    // Across the whole frame there is no room left, and a zoom without effect is refused.
    const across = track([
      {
        start: 2000000,
        end: 4000000,
        boxes: [
          { at: 2000000, x: 0, y: 200, width: 200, height: 260 },
          { at: 3999999, x: 1720, y: 200, width: 200, height: 260 },
        ],
      },
    ]);
    expect(() => plan({ track: across })).toThrow(/no room/);
  });
  it("looks only at the time of the zoom and at trusted boxes", () => {
    const box = { y: 200, width: 200, height: 260 };
    const subject = track([
      { start: 0, end: 1900000, boxes: [{ at: 0, x: 0, ...box }] },
      {
        start: 2000000,
        end: 3000000,
        boxes: [
          { at: 2000000, x: 800, ...box },
          { at: 2500000, x: 1700, ...box, confidence: 0.4 },
        ],
      },
      { start: 5000000, end: 6000000, boxes: [{ at: 5000000, x: 1700, ...box }] },
    ]);
    const region = subjectRegion({ track: subject, reframe: null, composition: HD }, 2e6, 4e6)!;
    expect(region.left * 1920).toBeCloseTo(800, 9);
    expect(region.right * 1920).toBeCloseTo(1000, 9);
    // No subject during the zoom, or none inside the crop: the same as without a track.
    expect(plan({ track: subject, startUs: "3000000" })).toEqual(plan({ startUs: "3000000" }));
    const composition = REFRAME_ASPECTS["9:16"],
      center = reframe(null);
    expect(plan({ track: head(0), reframe: center, composition })).toEqual(
      plan({ reframe: center, composition }),
    );
  });
  it("counts a crop path that turns back during the zoom", () => {
    const path: ReframeV1 = {
        ...reframe(head(600)),
        segments: [
          {
            startUs: "0",
            endUs: String(LENGTH),
            layout: "track",
            keyframes: [400, 590, 400].map((x, i) => ({ atUs: String((i + 2) * 1e6), x, y: 0 })),
          },
        ],
      },
      composition = REFRAME_ASPECTS["9:16"],
      region = subjectRegion({ track: head(600), reframe: path, composition }, 2e6, 4e6)!;
    expect(region.left).toBeCloseTo(10 / 607.5, 9);
    expect(region.right).toBeCloseTo(400 / 607.5, 9);
  });
  it("never shows less than the subject, at any time, for any track, crop and request", () => {
    // Boxes around one place of their range: near it like a person, or anywhere like a jump.
    const range = fc
      .record({
        x: uniform(0, 1),
        y: uniform(0, 1),
        reach: fc.constantFrom(0, 0.1, 0.3, 1),
        steps: fc.array(
          fc.record({
            x: uniform(0, 1),
            y: uniform(0, 1),
            width: uniform(20, 500),
            height: uniform(20, 500),
            confidence: fc.constantFrom(0.9, 0.9, 0.9, 0.3),
          }),
          { minLength: 1, maxLength: 6 },
        ),
      })
      .map(({ x, y, reach, steps }) =>
        steps.map((b) => ({
          ...b,
          x: (x + (b.x - x) * reach) * (HD.width - b.width),
          y: (y + (b.y - y) * reach) * (HD.height - b.height),
        })),
      );
    let planned = 0,
      weaker = 0;
    fc.assert(
      fc.property(
        fc.record({
          ranges: fc.array(range, { minLength: 1, maxLength: 3 }),
          crop: fc.constantFrom("none", "tracked", "center", "blur"),
          aspect: fc.constantFrom<ReframeAspect>("9:16", "1:1", "16:9"),
          start: fc.integer({ min: 0, max: 8000000 }),
          length: fc.integer({ min: 100000, max: 2000000 }),
          easeIn: uniform(0, 0.5),
          easeOut: uniform(0, 0.5),
          easing: fc.constantFrom(...ZOOM_EASINGS),
          intensity: uniform(1.01, 3),
          point: fc.option(
            fc.record({
              x: uniform(0, 1),
              y: uniform(0, 1),
            }),
          ),
        }),
        (c) => {
          const span = Math.floor(LENGTH / c.ranges.length),
            subject = track(
              c.ranges.map((boxes, i) => ({
                start: i * span,
                end: (i + 1) * span - 300000,
                boxes: boxes.map((b, j) => ({
                  ...b,
                  at: i * span + Math.floor((j * (span - 300000)) / boxes.length),
                })),
              })),
            );
          let path: ReframeV1 | null = null;
          try {
            if (c.crop !== "none")
              path = reframe(
                c.crop === "tracked" ? subject : null,
                c.aspect,
                c.crop === "blur" ? "blur" : "center",
              );
          } catch {
            return; // Jumping boxes can make a crop path that US-310 refuses.
          }
          const out = path ? REFRAME_ASPECTS[c.aspect] : HD;
          let zoom: ZoomV1;
          try {
            zoom = plan({
              track: subject,
              reframe: path,
              composition: out,
              startUs: String(c.start),
              endUs: String(c.start + c.length),
              easeInUs: String(Math.floor(c.easeIn * c.length)),
              easeOutUs: String(Math.floor(c.easeOut * c.length)),
              easing: c.easing,
              intensity: c.intensity,
              point: c.point,
            });
          } catch (error) {
            expect(String(error)).toMatch(/no room/);
            return;
          }
          planned++;
          if (peak(zoom) < c.intensity - 0.01) weaker++;
          expect(zoom.intensity).toBe(c.intensity);
          const times = Array.from({ length: 60 }, (_, i) => c.start + (i * c.length) / 60);
          for (const time of [...times, c.start + c.length - 1]) {
            const view = zoomAt(zoom, time)!;
            expect(view.scale).toBeGreaterThanOrEqual(1);
            expect(view.scale).toBeLessThanOrEqual(c.intensity + 1e-9);
            for (const start of [view.x, view.y]) {
              expect(start).toBeGreaterThanOrEqual(0);
              expect(start + view.size).toBeLessThanOrEqual(1 + 1e-9);
            }
            const seen = subjectOnScreen(subject, path, out, time);
            if (!seen) continue;
            const slack = 1e-6;
            expect(seen.left).toBeGreaterThanOrEqual(view.x * out.width - slack);
            expect(seen.right).toBeLessThanOrEqual((view.x + view.size) * out.width + slack);
            expect(seen.top).toBeGreaterThanOrEqual(view.y * out.height - slack);
            expect(seen.bottom).toBeLessThanOrEqual((view.y + view.size) * out.height + slack);
          }
        },
      ),
      { numRuns: 400, seed: 311 },
    );
    // The property is only worth something when zooms were planned, and some were limited.
    expect(planned).toBeGreaterThan(150);
    expect(weaker).toBeGreaterThan(50);
    // 400 planned zooms take 2 to 4 s, and took 37 s on an overloaded machine (load 29, 4 cores).
  }, 60_000);
  it("reads a long track with a long path in one pass", () => {
    const busy = track([
      {
        start: 0,
        end: LENGTH,
        boxes: Array.from({ length: 100000 }, (_, i) => ({
          at: i * 100,
          x: 800 + (i % 7),
          y: 200,
          width: 200,
          height: 260,
        })),
      },
    ]);
    const path: ReframeV1 = {
      schemaVersion: "1.0.0",
      aspect: "16:9",
      segments: Array.from({ length: 2000 }, (_, i) => ({
        startUs: String(i * 5000),
        endUs: String((i + 1) * 5000),
        layout: i % 2 ? ("center" as const) : ("blur" as const),
        keyframes: [],
      })),
    };
    const started = performance.now();
    plan({ track: busy, reframe: path, startUs: "0", endUs: String(LENGTH) });
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe("US-311 zooms as undoable edits", () => {
  const timeline = () =>
    new Timeline(id(1), id(2), "0", {
      composition: { ...HD, frameRate: rate, durationUs: 20000000n },
      sources: [{ id: id(4), kind: "video", durationUs: String(LENGTH) }],
      tracks: [
        new Track(id(3), id(1), "video", [
          new Clip(id(5), id(3), "0", String(LENGTH), {
            sourceId: id(4),
            effects: [new Effect(id(6), id(5), "opacity", 0.5)],
          }),
        ]),
        new Track(id(7), id(1), "audio", [
          new Clip(id(8), id(7), "0", String(LENGTH), { kind: "audio", sourceId: id(4) }),
        ]),
      ],
    });
  const add = (n = 20, change: Partial<ZoomPlanInput> = {}, clipId = id(5)) =>
    AddZoom(id(n), id(1), { clipId, effectId: id(n + 100), zoom: plan(change) });
  const crop = (n = 50) =>
    ReframeTimeline(id(n), id(1), {
      aspect: "9:16",
      clips: [{ clipId: id(5), effectId: id(n + 100), reframe: reframe(head(600)) }],
    });
  const viewAt = (t: Timeline, timeUs: bigint) => {
    const clip = t.tracks[0]!.clips.find(
      (c) => c.timelineStartUs <= timeUs && timeUs < c.timelineEndUs,
    )!;
    const source = Number(clip.inPoint + timeUs - clip.timelineStartUs);
    return clip.effects.flatMap((e) => (e.zoom && zoomAt(e.zoom, source)) ?? []);
  };
  const zoomsOf = (t: Timeline) =>
    t.tracks[0]!.clips.map((c) => c.effects.flatMap((e) => (e.zoom ? [String(e.id)] : [])));

  it("stores the intensity on the clip, undoes, redoes and replays", () => {
    const before = timeline(),
      bus = new CommandBus(before);
    bus.apply(add());
    const effects = bus.timeline.toSnapshot().tracks[0]!.clips[0]!.effects;
    expect(effects.map((e) => e.kind)).toEqual(["opacity", "zoom"]);
    expect(effects[1]!.value).toMatchObject({ intensity: 1.5, easing: "ease-in-out" });
    expect(bus.timeline.composition).toEqual(before.composition);
    const zoomed = bus.timeline.toSnapshot();
    expect(Object.isFrozen(bus.timeline.tracks[0]!.clips[0]!.effects[1]!.zoom!.window)).toBe(true);
    expect(bus.undo().toSnapshot()).toEqual(before.toSnapshot());
    expect(bus.redo().toSnapshot()).toEqual(zoomed);
    // A second word of the same clip, right after the first.
    bus.apply(add(21, { startUs: "4000000", endUs: "5000000", intensity: 1.2 }));
    expect(zoomsOf(bus.timeline)).toEqual([[id(120), id(121)]]);
    expect(replay(before, bus.commandLog()).toSnapshot()).toEqual(bus.timeline.toSnapshot());
    const restored = CommandBus.restoreHistory(bus.serializeHistory());
    expect(restored.timeline.toSnapshot()).toEqual(bus.timeline.toSnapshot());
    expect(restored.undo().toSnapshot()).toEqual(zoomed);
  });
  it("is command 7 in 1.6.0 documents and nothing older", () => {
    const applied = applyCommand(timeline(), add()),
      bus = new CommandBus(timeline());
    bus.apply(add());
    expect(applied.command.schemaVersion).toBe(7);
    expect(applied.inverse.schemaVersion).toBe("1.6.0");
    expect(bus.commandLog().schemaVersion).toBe("1.6.0");
    const history = JSON.parse(bus.serializeHistory()) as { schemaVersion: unknown };
    expect(history.schemaVersion).toBe("1.6.0");
    for (const schemaVersion of [1, "1.1.0", "1.2.0", "1.3.0", "1.4.0", "1.5.0", "9.9.9"]) {
      expect(() => applyInverse(applied.timeline, { ...applied.inverse, schemaVersion })).toThrow();
      expect(() => parseCommandLog({ ...bus.commandLog(), schemaVersion })).toThrow();
      expect(() => CommandBus.restoreHistory({ ...history, schemaVersion })).toThrow();
    }
    for (const schemaVersion of [1, 4, 5, 6, 8])
      expect(() => parseCommand({ ...add(), schemaVersion })).toThrow(/version/);
    // A crop path alone still needs only 1.3.0; with a zoom on it the history moves on.
    const both = new CommandBus(timeline());
    both.apply(crop());
    expect(both.commandLog().schemaVersion).toBe("1.3.0");
    both.apply(
      add(21, {
        track: head(600),
        reframe: reframe(head(600)),
        composition: REFRAME_ASPECTS["9:16"],
      }),
    );
    expect(both.commandLog().schemaVersion).toBe("1.6.0");
    const undone = both.undo();
    expect(
      applyCommand(
        undone,
        TrimClip(id(30), id(1), { clipId: id(5), startUs: "0", endUs: "1000000" }),
      ).inverse.schemaVersion,
    ).toBe("1.3.0");
  });
  it("combines with a crop path only in the order crop, then zoom", () => {
    const cropped = applyCommand(timeline(), crop()).timeline,
      both = applyCommand(cropped, add()).timeline;
    expect(both.tracks[0]!.clips[0]!.effects.map((e) => e.kind)).toEqual([
      "opacity",
      "reframe",
      "zoom",
    ]);
    expect(() => applyCommand(both, crop(51))).toThrow(/before adding zooms/);
    expect(() => applyCommand(applyCommand(timeline(), add()).timeline, crop())).toThrow(
      /before adding zooms/,
    );
  });
  it("shows the same picture after trim, split and move, and drops a zoom that is cut away", () => {
    const start = applyCommand(timeline(), add()).timeline;
    const trimmed = applyCommand(
      start,
      TrimClip(id(30), id(1), { clipId: id(5), startUs: "2100000", endUs: "9000000" }),
    ).timeline;
    const split = applyCommand(
      trimmed,
      SplitClip(id(31), id(1), {
        clipId: id(5),
        atUs: "2300000",
        rightClipId: id(40),
        rightEffectIds: [id(41), id(42)],
      }),
    ).timeline;
    expect(zoomsOf(split)).toEqual([[id(120)], [id(42)]]);
    for (let t = 2100000n; t < 9000000n; t += 33333n)
      expect(viewAt(split, t)).toEqual(viewAt(start, t));
    const moved = applyCommand(
      start,
      MoveClip(id(32), id(1), { clipId: id(5), trackId: id(3), startUs: "1000000" }),
    ).timeline;
    expect(viewAt(moved, 3200000n)).toEqual(viewAt(start, 2200000n));
    expect(viewAt(moved, 3200000n)).toHaveLength(1);
    const later = applyCommand(
      start,
      SplitClip(id(33), id(1), {
        clipId: id(5),
        atUs: "4000000",
        rightClipId: id(40),
        rightEffectIds: [id(41), id(42)],
      }),
    );
    expect(zoomsOf(later.timeline)).toEqual([[id(120)], []]);
    expect(applyInverse(later.timeline, later.inverse).toSnapshot()).toEqual(start.toSnapshot());
  });
  it("survives several cuts of one command, which name the effects of the original clip", () => {
    let zoomed = applyCommand(timeline(), add()).timeline;
    zoomed = applyCommand(zoomed, add(21, { startUs: "7000000", endUs: "8000000" })).timeline;
    let next = 200;
    const removal = proposeRangeRemoval(zoomed, {
      commandId: id(60),
      clipId: id(5),
      ranges: [1000000n, 3000000n, 5000000n].map((startUs) => ({
        startUs,
        endUs: startUs + 500000n,
        source: "filler" as const,
      })),
      words: null,
      paddingUs: 0n,
      minimumClipUs: 200000n,
      identify: () => id(next++),
    });
    expect(removal.type).toBe("RemoveRanges");
    const cut = applyCommand(zoomed, removal);
    expect(zoomsOf(cut.timeline).map((z) => z.length)).toEqual([0, 1, 1, 1]);
    // 2.2 s of the source is now at 1.7 s, and 3.8 s at 2.8 s.
    expect(viewAt(cut.timeline, 1700000n)).toEqual(viewAt(zoomed, 2200000n));
    expect(viewAt(cut.timeline, 2800000n)).toEqual(viewAt(zoomed, 3800000n));
    expect(applyInverse(cut.timeline, cut.inverse).toSnapshot()).toEqual(zoomed.toSnapshot());
  });
  it("refuses what it cannot show", () => {
    const start = applyCommand(timeline(), add()).timeline;
    expect(() => applyCommand(start, add(21, { startUs: "3999999", endUs: "5000000" }))).toThrow(
      /one at a time/,
    );
    expect(() => applyCommand(timeline(), add(20, {}, id(8)))).toThrow(/picture clip/);
    expect(() => applyCommand(timeline(), add(20, {}, id(99)))).toThrow(/missing clip/);
    const trimmed = applyCommand(
      timeline(),
      TrimClip(id(30), id(1), { clipId: id(5), startUs: "2000001", endUs: "9000000" }),
    ).timeline;
    expect(() => applyCommand(trimmed, add())).toThrow(/outside the source range/);
    const clip = start.tracks[0]!.clips[0]!.toSnapshot();
    expect(() => InsertClip(id(60), id(1), { clip })).toThrow(/only through AddZoom/);
    const many = (count: number) =>
      new Track(id(3), id(1), "video", [
        new Clip(id(5), id(3), "0", String(LENGTH), {
          sourceId: id(4),
          effects: Array.from(
            { length: count },
            (_, i) =>
              new Effect(id(1000 + i), id(5), "zoom", {
                ...plan({ easeInUs: "0", easeOutUs: "0" }),
                startUs: String(i * 100000),
                endUs: String((i + 1) * 100000),
              }),
          ),
        }),
      ]);
    expect(() => many(101)).toThrow(/one at a time/);
    const tracks = (n: number) =>
      Array.from({ length: n }, (_, t) => {
        const { clips } = many(100).toSnapshot(),
          trackId = id(2000 + t),
          clipId = id(3000 + t);
        return Track.restore({
          id: trackId,
          timelineId: id(1),
          kind: "video",
          transitions: [],
          clips: clips.map((c) => ({
            ...c,
            id: clipId,
            trackId,
            effects: c.effects.map((e, i) => ({ ...e, id: id(10000 * (t + 1) + i), clipId })),
          })),
        });
      });
    const make = (n: number) =>
      new Timeline(id(1), id(2), "0", {
        composition: { ...HD, frameRate: rate, durationUs: 10000000n },
        sources: [{ id: id(4), kind: "video", durationUs: String(LENGTH) }],
        tracks: tracks(n),
      });
    expect(MAX_TIMELINE_ZOOMS).toBe(500);
    expect(make(5).tracks).toHaveLength(5);
    expect(() => make(6)).toThrow(/bound/);
  });
  it("rejects malformed zooms", () => {
    const zoom = plan();
    expect(restoreZoom(zoom)).toEqual(zoom);
    for (const change of [
      { schemaVersion: "1.1.0" },
      { startUs: "4000000" },
      { endUs: "2099999" },
      { startUs: 2000000 },
      { startUs: "2000000.5" },
      { easeInUs: "1500001" },
      { easing: "bounce" },
      { easing: "toString" },
      { intensity: 1 },
      { intensity: 3.01 },
      { intensity: Number.NaN },
      // A window that magnifies more than the recorded intensity, or leaves the frame.
      { intensity: 1.4 },
      { window: { ...zoom.window, size: 660000 } },
      { window: { ...zoom.window, size: 1000000 } },
      { window: { ...zoom.window, x: 333334 } },
      { window: { ...zoom.window, y: -1 } },
      { window: { ...zoom.window, x: 0.5 } },
      { url: "https://example.com" },
    ])
      expect(() => restoreZoom({ ...zoom, ...change }), JSON.stringify(change)).toThrow();
  });
  it("shows whole frames: every frame of the range has a view, and no other", () => {
    const zoom = plan();
    const active = Array.from({ length: 150 }, (_, n) => Number(frameTime(BigInt(n), rate))).filter(
      (t) => zoomAt(zoom, t),
    );
    expect(active).toHaveLength(60);
    expect([active[0], active.at(-1)]).toEqual([2000000, 3966667]);
  });
});
