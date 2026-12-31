import { expect, it } from "vitest";
import {
  AddComponent,
  CommandBus,
  DeleteRange,
  SplitClip,
  TrimClip,
  applyCommand,
  parseCommand,
  replay,
} from "./commands.js";
import {
  COMPONENT_LIMITS,
  MAX_TIMELINE_COMPONENTS,
  restoreComponentInstance,
  type ComponentInstanceV1,
} from "./component-instance.js";
import { Timeline, timelineVersion } from "./timeline.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const empty = new Timeline(id(1), id(2), "0", {
  composition: {
    width: 1920,
    height: 1080,
    frameRate: { numerator: 30n, denominator: 1n },
    durationUs: 6000000n,
  },
});
const TRACK = id(5);
const instance = (n: number, props: unknown = { text: "Hello" }) =>
  ({ id: id(n), name: "title", version: "1.0.0", props }) as ComponentInstanceV1;
/** Component n on clip n + 100. */
const add = (n: number, startUs = "1000000", endUs = "3000000", trackId = TRACK) =>
  AddComponent(id(n + 200), empty.id, {
    component: instance(n),
    clipId: id(n + 100),
    trackId,
    startUs,
    endUs,
  });

it("US-401: an instance gets a graphics track on top, and undo removes both", () => {
  const bus = new CommandBus(empty);
  bus.apply(add(10));
  bus.apply(add(11, "3000000", "4000000"));
  const snapshot = bus.timeline.toSnapshot();
  expect(snapshot.componentsV1!.map((c) => c.id)).toEqual([id(10), id(11)]);
  expect(snapshot.tracks.map((t) => [t.kind, t.clips.map((c) => c.componentId)])).toEqual([
    ["graphics", [id(10), id(11)]],
  ]);
  expect(snapshot.composition).toEqual(empty.toSnapshot().composition);
  expect(timelineVersion(bus.timeline)).toBe("1.7.0");
  const history = bus.serializeHistory();
  expect(JSON.parse(history).schemaVersion).toBe("1.7.0");
  expect(CommandBus.restoreHistory(history).timeline.toSnapshot()).toEqual(snapshot);
  expect(replay(empty, bus.commandLog()).toSnapshot()).toEqual(snapshot);
  bus.undo();
  bus.undo();
  // Without a component the snapshot, and so its hash, is the same as before the feature.
  expect(bus.timeline.toSnapshot()).toEqual(empty.toSnapshot());
  expect("componentsV1" in bus.timeline.toSnapshot()).toBe(false);
});

it("US-401: a component stays as long as a clip shows it", () => {
  const cut = (timeline: Timeline, startUs: string, endUs: string) =>
    applyCommand(timeline, DeleteRange(id(300), empty.id, { startUs, endUs, fragments: [] }))
      .timeline;
  let { timeline } = applyCommand(empty, add(10));
  timeline = applyCommand(
    timeline,
    SplitClip(id(301), empty.id, {
      clipId: id(110),
      atUs: "2000000",
      rightClipId: id(120),
      rightEffectIds: [],
    }),
  ).timeline;
  expect(timeline.componentsV1.map((c) => c.id)).toEqual([id(10)]);
  const half = cut(timeline, "1000000", "2000000");
  expect(half.componentsV1).toHaveLength(1);
  const none = applyCommand(
    applyCommand(empty, add(10)).timeline,
    DeleteRange(id(302), empty.id, { startUs: "500000", endUs: "3500000", fragments: [] }),
  );
  expect(none.timeline.componentsV1).toEqual([]);
  // The undo of the cut brings the component back.
  const bus = new CommandBus(applyCommand(empty, add(10)).timeline);
  bus.apply(none.command);
  expect(bus.undo().componentsV1).toHaveLength(1);
});

it("US-401: an instance fits its track and the composition", () => {
  const { timeline } = applyCommand(empty, add(10));
  // Overlap, an identity that exists, and an end after the video.
  expect(() => applyCommand(timeline, add(11, "2000000", "4000000"))).toThrow();
  expect(() => applyCommand(timeline, add(10, "4000000", "5000000"))).toThrow();
  expect(() => applyCommand(empty, add(10, "5000000", "6000001"))).toThrow(/outlast/);
  expect(() => add(10, "2000000", "2000000")).toThrow();
  const trimmed = applyCommand(
    timeline,
    TrimClip(id(303), empty.id, { clipId: id(110), startUs: "1500000", endUs: "2500000" }),
  );
  expect(trimmed.timeline.componentsV1).toEqual(timeline.componentsV1);
});

it("US-401: a timeline holds no component that nothing shows, and a bounded number of them", () => {
  const snapshot = applyCommand(empty, add(10)).timeline.toSnapshot();
  expect(() =>
    Timeline.restore({ ...snapshot, componentsV1: [...snapshot.componentsV1!, instance(11)] }),
  ).toThrow(/shows each/);
  expect(() =>
    Timeline.restore({ ...snapshot, componentsV1: [instance(10), instance(10)] }),
  ).toThrow();
  const clip = snapshot.tracks[0]!.clips[0]!,
    many = Array.from({ length: MAX_TIMELINE_COMPONENTS + 1 }, (_, i) => i);
  const full = (count: number) =>
    Timeline.restore({
      ...snapshot,
      tracks: [
        {
          ...snapshot.tracks[0]!,
          clips: many.map((i) => ({
            ...clip,
            id: id(1000 + i),
            componentId: id(2000 + i),
            outPoint: "10000",
            timelineStartUs: String(i * 10000),
          })),
        },
      ],
      componentsV1: many.slice(0, count).map((i) => instance(2000 + i)),
    });
  expect(full(MAX_TIMELINE_COMPONENTS).componentsV1).toHaveLength(MAX_TIMELINE_COMPONENTS);
  expect(() => full(MAX_TIMELINE_COMPONENTS + 1)).toThrow(/bounded/);
});

it("US-401: props are plain bounded data in one canonical order", () => {
  const restored = restoreComponentInstance(instance(10, { b: [{ z: 1.5, a: "مرحبا" }], a: true }));
  expect(JSON.stringify(restored.props)).toBe('{"a":true,"b":[{"a":"مرحبا","z":1.5}]}');
  expect(restoreComponentInstance(instance(10, {})).props).toEqual({});
  const nested = (depth: number): unknown => (depth ? { a: nested(depth - 1) } : 1);
  for (const props of [
    null,
    [],
    "text",
    { a: null },
    { a: undefined },
    { a: NaN },
    { a: () => 1 },
    { a: new Date(0) },
    { a: [1, , 2] }, // eslint-disable-line no-sparse-arrays
    { "a-b": 1 },
    { A: 1 },
    { constructor: { "": 1 } },
    JSON.parse('{"__proto__":{"a":1}}'),
    { a: "\ud800" },
    { a: "x".repeat(COMPONENT_LIMITS.textLength + 1) },
    { a: Array(COMPONENT_LIMITS.propsValues).fill(1) },
    Object.fromEntries(Array.from({ length: COMPONENT_LIMITS.props + 1 }, (_, i) => [`p${i}`, 1])),
    nested(COMPONENT_LIMITS.propsDepth + 1),
  ])
    expect(() => restoreComponentInstance(instance(10, props))).toThrow();
});

it("US-401: a component is named by an identifier and an exact version", () => {
  const command = add(10);
  expect(command.schemaVersion).toBe(8);
  for (const schemaVersion of [1, 7, 9, "8"])
    expect(() => parseCommand({ ...command, schemaVersion })).toThrow();
  for (const change of [
    { name: "" },
    { name: "../title" },
    { name: "Title" },
    { name: "a".repeat(41) },
    { name: "https://example.com/title" },
    { version: "1.0" },
    { version: "^1.0.0" },
    { version: "1.0.0\n" },
    { source: "external" },
  ])
    expect(() => restoreComponentInstance({ ...instance(10), ...change })).toThrow();
});
