import fc from "fast-check";
import { expect, it } from "vitest";
import {
  AddTransition,
  CommandBus,
  DeleteRange,
  MoveClip,
  RemoveRanges,
  SplitClip,
  TrimClip,
  applyCommand,
  parseCommand,
  replay,
  type EditCommand,
  type FragmentIds,
  type PluginTransition,
} from "./commands.js";
import { diffTimelines } from "./timeline-diff.js";
import { Clip, Timeline, Track, Transition, timelineVersion } from "./timeline.js";
import { MAX_TIMELINE_TRANSITIONS, maximumTransitionUs, transitionWindow } from "./transition.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [TIMELINE, TRACK, SOURCE] = [id(1), id(5), id(4)] as [string, string, string];
/** Clips of these lengths, one after another, on one track. Clip n has the ID n + 100. */
function timeline(lengths: readonly bigint[], kind: "video" | "overlay" | "audio" = "video") {
  let at = 0n;
  const clips = lengths.map((length, n) => {
    const timelineStartUs = at;
    at += length;
    return new Clip(id(100 + n), TRACK, 0n, length, { kind, sourceId: SOURCE, timelineStartUs });
  });
  return new Timeline(TIMELINE, id(2), "0", {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: { numerator: 30n, denominator: 1n },
      durationUs: at,
    },
    sources: [{ id: SOURCE, kind: "video", durationUs: 60000000n }],
    tracks: [new Track(TRACK, TIMELINE, kind, clips)],
  });
}
const plugin = (from = 0, durationUs = "500000", change: object = {}) =>
  ({
    id: id(200 + from),
    fromClipId: id(100 + from),
    toClipId: id(101 + from),
    kind: "component",
    durationUs,
    component: { name: "slide", version: "1.0.0", props: { direction: "left" } },
    sound: "crossfade",
    ...change,
  }) as PluginTransition;
let commands = 1000;
const add = (transition = plugin()) => AddTransition(id(commands++), TIMELINE, { transition });
const three = timeline([4000000n, 2000000n, 4000000n]);
const joins = (t: Timeline) =>
  t.tracks[0]!.transitions.map((tr) => [tr.fromClipId, tr.toClipId, String(tr.durationUs)]);

it("US-403 AC2: the type and the duration are recorded on the timeline, and undo removes them", () => {
  const bus = new CommandBus(three),
    dip = plugin(1, "300000", { sound: "dip" });
  bus.apply(add());
  bus.apply(add(dip));
  const snapshot = bus.timeline.toSnapshot();
  expect(snapshot.tracks[0]!.transitions).toEqual([plugin(), dip]);
  // The clips themselves do not change: the transition only says how the join is drawn.
  expect(snapshot.tracks[0]!.clips).toEqual(three.toSnapshot().tracks[0]!.clips);
  expect(timelineVersion(bus.timeline)).toBe("1.9.0");
  expect(bus.commandLog().schemaVersion).toBe("1.9.0");
  expect(bus.commandLog().commands.map((c) => c.schemaVersion)).toEqual([10, 10]);
  expect(CommandBus.restoreHistory(bus.serializeHistory()).timeline.toSnapshot()).toEqual(snapshot);
  expect(replay(three, bus.commandLog()).toSnapshot()).toEqual(snapshot);
  const { transitions } = diffTimelines(three, bus.timeline);
  expect(transitions).toEqual({ added: 2, removed: 0, changed: 0 });
  bus.undo();
  bus.undo();
  expect(bus.timeline.toSnapshot()).toEqual(three.toSnapshot());
  expect(timelineVersion(bus.timeline)).toBe(1);
});

it("a join has one transition, and the new one replaces it", () => {
  const cut = new Timeline(TIMELINE, id(2), "0", {
    composition: three.composition,
    sources: three.sources,
    tracks: [
      new Track(TRACK, TIMELINE, "video", three.tracks[0]!.clips, [
        new Transition(id(300), id(100), id(101), "cut", 0n),
        new Transition(id(301), id(101), id(102), "dissolve", 1000000n),
      ]),
    ],
  });
  const applied = applyCommand(cut, add()).timeline;
  expect(applied.tracks[0]!.transitions.map((t) => t.kind)).toEqual(["dissolve", "component"]);
  const again = applyCommand(applied, add(plugin(0, "250000", { id: id(210) }))).timeline;
  expect(joins(again)).toContainEqual([id(100), id(101), "250000"]);
  expect(joins(again)).toHaveLength(2);
});

it("US-403 AC1: a transition is at most half as long as the shorter clip, and needs a join", () => {
  // Clip 1 has two seconds.
  expect(() => applyCommand(three, add(plugin(0, "1000000")))).not.toThrow();
  for (const refused of [
    plugin(0, "1000001"),
    plugin(1, "1000001"),
    plugin(2),
    plugin(0, "500000", { toClipId: id(102) }),
    plugin(1, "500000", { toClipId: id(100) }),
    plugin(0, "500000", { fromClipId: id(999) }),
    // The ID of a clip.
    plugin(0, "500000", { id: id(100) }),
  ])
    expect(() => applyCommand(three, add(refused))).toThrow();
  expect(() => applyCommand(timeline([4000000n, 4000000n], "audio"), add())).toThrow(/visual/);
  expect(() => applyCommand(timeline([4000000n, 4000000n], "overlay"), add())).not.toThrow();
  const parted = applyCommand(
    three,
    TrimClip(id(400), TIMELINE, { clipId: id(100), startUs: "0", endUs: "3999999" }),
  ).timeline;
  expect(() => applyCommand(parted, add())).toThrow(/touching/);
});

it("properties: the window stays inside both clips and away from the next transition", () => {
  const length = fc.bigInt(1n, 20000000n);
  fc.assert(
    fc.property(length, length, length, fc.bigInt(0n, 1000000n), (a, b, c, share) => {
      const t = timeline([a, b, c]),
        [first, second, third] = t.tracks[0]!.clips as [Clip, Clip, Clip],
        most = (x: bigint, y: bigint) => (maximumTransitionUs(x, y) * share) / 1000000n,
        [one, two] = [most(a, b), most(b, c)];
      fc.pre(one > 0n && two > 0n);
      const joined = [plugin(0, String(one)), plugin(1, String(two))].reduce(
        (state, transition) => applyCommand(state, add(transition)).timeline,
        t,
      );
      expect(joins(joined)).toHaveLength(2);
      const left = transitionWindow(second.timelineStartUs, one),
        right = transitionWindow(third.timelineStartUs, two);
      expect(left.endUs - left.startUs).toBe(one);
      expect(right.endUs - right.startUs).toBe(two);
      expect(left.startUs >= first.timelineStartUs).toBe(true);
      expect(left.endUs <= right.startUs).toBe(true);
      expect(right.endUs <= third.timelineEndUs).toBe(true);
    }),
    { numRuns: 300, seed: 403 },
  );
});

it("an edit that parts the clips or leaves one too short takes the transition out", () => {
  const joined = [plugin(), plugin(1)].reduce(
      (t, transition) => applyCommand(t, add(transition)).timeline,
      three,
    ),
    both = joins(joined),
    [first, second] = both as [string[], string[]],
    after = (command: EditCommand) => joins(applyCommand(joined, command).timeline),
    inside = (n: number): FragmentIds[] => [
      { clipId: id(100 + n), rightClipId: id(150), rightEffectIds: [] },
    ],
    cut = (startUs: string, endUs: string, fragments: FragmentIds[] = []) =>
      DeleteRange(id(500), TIMELINE, { startUs, endUs, fragments }),
    split = (n: number, atUs: string) =>
      SplitClip(id(500), TIMELINE, {
        clipId: id(100 + n),
        atUs,
        rightClipId: id(150),
        rightEffectIds: [],
      });

  // Clip 0 ends earlier, so there is a gap.
  expect(
    after(TrimClip(id(500), TIMELINE, { clipId: id(100), startUs: "0", endUs: "3500000" })),
  ).toEqual([second]);
  expect(
    after(MoveClip(id(500), TIMELINE, { clipId: id(102), trackId: TRACK, startUs: "9000000" })),
  ).toEqual([first]);
  // Each half of clip 1 is half a second long, and the transitions need a whole one.
  expect(after(cut("4500000", "5500000", inside(1)))).toEqual([]);
  // The removed range touches the join.
  expect(after(cut("4000000", "4500000"))).toEqual([second]);
  // One second of clip 0 is left, and then one microsecond less.
  expect(after(cut("0", "3000000"))).toEqual(both);
  expect(after(cut("0", "3000001"))).toEqual([second]);
  // Far from the join the transition moves to the piece that touches it.
  expect(after(cut("1000000", "2000000", inside(0)))).toEqual([
    [id(150), id(101), "500000"],
    second,
  ]);
  expect(after(split(2, "9000000"))).toEqual(both);
  expect(after(split(0, "3500000"))).toEqual([second]);
  const ranges = RemoveRanges(id(500), TIMELINE, {
    clipId: id(102),
    removals: [
      {
        startUs: "6200000",
        endUs: "9500000",
        fragments: inside(2),
        requested: [{ startUs: "200000", endUs: "3500000", source: "filler" }],
      },
    ],
    skipped: [],
  });
  expect(after(ranges)).toEqual([first]);
  // Undo brings it back.
  const bus = new CommandBus(joined);
  bus.apply(ranges);
  expect(joins(bus.undo())).toEqual(both);
});

it("a dissolve of an older document keeps its rules", () => {
  const value = three.toSnapshot();
  value.tracks[0]!.transitions = [
    {
      id: id(300),
      fromClipId: id(100),
      toClipId: id(101),
      kind: "dissolve",
      durationUs: "2000000",
    },
  ];
  const old = Timeline.restore(value);
  expect(timelineVersion(old)).toBe(1);
  expect(old.toSnapshot()).toEqual(value);
  const trim = TrimClip(id(400), TIMELINE, { clipId: id(100), startUs: "0", endUs: "3000000" });
  expect(() => applyCommand(old, trim)).toThrow(/touching/);
});

it("the number of transitions is bounded", () => {
  const value = timeline(
      Array.from({ length: MAX_TIMELINE_TRANSITIONS + 2 }, () => 400000n),
    ).toSnapshot(),
    first = (count: number) => {
      value.tracks[0]!.transitions = Array.from({ length: count }, (_, n) =>
        plugin(n, "200000", { id: id(5000 + n) }),
      );
      return value;
    };
  expect(() => Timeline.restore(first(MAX_TIMELINE_TRANSITIONS))).not.toThrow();
  expect(() => Timeline.restore(first(MAX_TIMELINE_TRANSITIONS + 1))).toThrow(/bound/);
});

it("a malformed transition is refused, and its data cannot be changed later", () => {
  const command = add();
  for (const change of [
    { kind: "dissolve" },
    { kind: "cut", durationUs: "0" },
    { kind: "wipe" },
    { durationUs: "0" },
    { durationUs: "-1" },
    { durationUs: 500000 },
    { sound: "mute" },
    { sound: undefined },
    { component: undefined },
    { component: null },
    { component: { name: "../slide", version: "1.0.0", props: {} } },
    { component: { name: "slide", version: "latest", props: {} } },
    { component: { name: "slide", version: "1.0.0", props: { onLoad: null } } },
    { component: { name: "slide", version: "1.0.0", props: {}, url: "https://example.com" } },
    { url: "https://example.com/slide.js" },
  ])
    expect(
      () => parseCommand({ ...command, payload: { transition: plugin(0, "500000", change) } }),
      JSON.stringify(change),
    ).toThrow();
  expect(() => parseCommand({ ...command, schemaVersion: 9 })).toThrow(/version/);
  const { id: transitionId, fromClipId, toClipId } = plugin();
  // The older kinds hold no component, and a command cannot add them.
  for (const [kind, durationUs] of [
    ["cut", "0"],
    ["dissolve", "1"],
  ]) {
    const older = { id: transitionId, fromClipId, toClipId, kind, durationUs };
    expect(() => Transition.restore(older)).not.toThrow();
    expect(() => Transition.restore({ ...plugin(), kind, durationUs })).toThrow();
    expect(() => parseCommand({ ...command, payload: { transition: older } })).toThrow(/component/);
  }
  const [transition] = applyCommand(three, command).timeline.tracks[0]!.transitions;
  expect(() => {
    (transition!.plugin!.component.props as Record<string, unknown>).direction = "up";
  }).toThrow(TypeError);
});
