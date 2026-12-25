import assert from "node:assert/strict";
import { test } from "vitest";
import fc from "fast-check";
import { createUuidV7 } from "../../kernel/id.js";
import {
  AddTimedCaption,
  CommandBus,
  ReframeTimeline,
  RemoveRanges,
  SetProperty,
  applyCommand,
  parseCommand,
  parseCommandLog,
  replay,
  type EditCommand,
} from "./commands.js";
import { DEFAULT_CAPTION_STYLE, segmentCaptionWords } from "./captions.js";
import { proposeRangeRemoval } from "./range-removal-command.js";
import { planReframe } from "./reframe-path.js";
import { reframeCovers } from "./reframe.js";
import type { RangeRemovalSource } from "./range-removal.js";
import { Timeline, type ClipSnapshot, type TimelineSnapshot } from "./timeline.js";

const id = (n: number) => createUuidV7(1700000000000 + n, new Uint8Array(10).fill(n % 256));
/** Clip IDs of a proposal come from its labels, in the order they are first asked for. */
const identities = (first: number) => {
  const known = new Map<string, string>();
  return (label: string) => {
    if (!known.has(label)) known.set(label, id(first + known.size));
    return known.get(label)!;
  };
};
const clip = (n: number, track: number, kind: "video" | "audio"): ClipSnapshot => ({
  id: id(n),
  trackId: id(track),
  kind,
  inPoint: "2000000",
  outPoint: "12000000",
  timelineStartUs: "1000000",
  sourceId: id(3),
  text: null,
  componentId: null,
  opacity: 1,
  volumeDb: 0,
  effects: [{ id: id(n + 1), clipId: id(n), kind: "gain", value: -3 }],
});
/** A 10 s clip that starts at source 2 s and composition 1 s, with a music clip under it. */
const snapshot = (): TimelineSnapshot => ({
  id: id(1),
  projectId: id(2),
  createdAt: "0",
  composition: {
    width: 320,
    height: 180,
    frameRate: { numerator: "25", denominator: "1" },
    durationUs: "11000000",
  },
  sources: [{ id: id(3), kind: "video", durationUs: "20000000" }],
  tracks: [
    {
      id: id(4),
      timelineId: id(1),
      kind: "video",
      transitions: [],
      clips: [clip(10, 4, "video")],
    },
    {
      id: id(5),
      timelineId: id(1),
      kind: "audio",
      transitions: [],
      clips: [clip(20, 5, "audio")],
    },
  ],
});
const range = (startUs: number, endUs: number, source: RangeRemovalSource = "explicit") => ({
  startUs: BigInt(startUs),
  endUs: BigInt(endUs),
  source,
});
const propose = (timeline: Timeline, ranges: ReturnType<typeof range>[], commandId = id(100)) =>
  proposeRangeRemoval(timeline, {
    commandId,
    clipId: id(10),
    ranges,
    words: null,
    paddingUs: 80000n,
    minimumClipUs: 200000n,
    identify: identities(1000),
  });
type RemoveRangesCommand = Extract<EditCommand, { type: "RemoveRanges" }>;
const three = [
  range(3000000, 4000000, "filler"),
  range(5000000, 6000000, "silence"),
  range(8000000, 9000000, "repetition"),
  range(8600000, 9400000, "explicit"),
  range(10000000, 10100000, "silence"),
];

test("one command removes every range, and one undo and one redo cover all of it", () => {
  const start = Timeline.restore(snapshot()),
    bus = new CommandBus(start),
    command = propose(start, three) as RemoveRangesCommand;
  const edited = bus.apply(command);
  assert.equal(bus.history.length, 1);
  for (const track of edited.toSnapshot().tracks) {
    assert.deepEqual(
      track.clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
      [
        ["1000000", "2000000", "3000000"],
        ["2000000", "4000000", "5080000"],
        ["3080000", "5920000", "8000000"],
        ["5160000", "9400000", "12000000"],
      ],
    );
    // The leftmost piece keeps the identity that every fragment refers to.
    assert.equal(track.clips[0]!.id, track.kind === "video" ? id(10) : id(20));
    assert.equal(new Set(track.clips.map((c) => c.id)).size, 4);
    assert.ok(track.clips.every((c) => c.effects[0]!.value === -3));
  }
  assert.equal(edited.composition.durationUs, 11000000n - 1000000n - 840000n - 1400000n);
  assert.deepEqual(bus.undo().toSnapshot(), snapshot());
  assert.equal(bus.canUndo, false);
  assert.deepEqual(bus.redo().toSnapshot(), edited.toSnapshot());
  assert.equal(bus.canRedo, false);
});

test("stored history keeps the source kind and requests of every cut and skipped range", () => {
  const start = Timeline.restore(snapshot()),
    bus = new CommandBus(start);
  bus.apply(propose(start, three));
  bus.undo();
  const stored = JSON.parse(bus.serializeHistory()) as {
    schemaVersion: unknown;
    entries: { command: RemoveRangesCommand }[];
  };
  assert.equal(stored.schemaVersion, "1.2.0");
  const { payload, schemaVersion } = stored.entries[0]!.command,
    wire = (i: number) => ({
      startUs: String(three[i]!.startUs),
      endUs: String(three[i]!.endUs),
      source: three[i]!.source,
    });
  assert.equal(schemaVersion, 3);
  assert.deepEqual(
    payload.removals.map((r) => r.requested),
    [[wire(0)], [wire(1)], [wire(2), wire(3)]],
  );
  assert.deepEqual(payload.skipped, [wire(4)]);
  const restored = CommandBus.restoreHistory(stored);
  assert.deepEqual(restored.timeline.toSnapshot(), snapshot());
  restored.redo();
  assert.equal(restored.commandLog().schemaVersion, "1.2.0");
  assert.deepEqual(
    replay(start, JSON.stringify(restored.commandLog())).toSnapshot(),
    restored.timeline.toSnapshot(),
  );
});

test("histories without a range removal keep their version, and older versions refuse one", () => {
  const start = Timeline.restore(snapshot()),
    opacity = SetProperty(id(101), id(1), { clipId: id(10), key: "opacity", value: 0.5 }),
    old = new CommandBus(start);
  old.apply(opacity);
  assert.equal(old.commandLog().schemaVersion, 1);
  assert.equal(JSON.parse(old.serializeHistory()).schemaVersion, 1);
  // A history written before this command existed can be continued with it.
  const continued = CommandBus.restoreHistory(old.serializeHistory());
  continued.apply(propose(continued.timeline, three));
  const history = JSON.parse(continued.serializeHistory());
  assert.equal(history.schemaVersion, "1.2.0");
  assert.deepEqual(CommandBus.restoreHistory(history).timeline, continued.timeline);
  for (const schemaVersion of [1, "1.1.0", "9.9.9", 3]) {
    assert.throws(() => CommandBus.restoreHistory({ ...history, schemaVersion }));
    assert.throws(() => parseCommandLog({ ...continued.commandLog(), schemaVersion }));
  }
  // The newest version also carries the older caption commands.
  const words = [{ text: "Hi", startUs: "3000000", endUs: "3500000", confidence: null }],
    rules = { maxCharacters: 32, maxLines: 2, maxCharactersPerSecond: 24, minDurationUs: "500000" };
  continued.apply(
    AddTimedCaption(id(102), id(1), {
      caption: {
        schemaVersion: "1.0.0",
        id: id(103),
        createdBy: id(2),
        assetId: id(3),
        sourceSha256: "a".repeat(64),
        sourceDurationUs: "20000000",
        evidence: { kind: "human-timed", version: "1.0.0", documentSha256: "b".repeat(64) },
        style: DEFAULT_CAPTION_STYLE,
        rules,
        blocks: segmentCaptionWords(words, "20000000", rules),
      },
    }),
  );
  const mixed = continued.serializeHistory();
  assert.equal(JSON.parse(mixed).schemaVersion, "1.2.0");
  assert.deepEqual(CommandBus.restoreHistory(mixed).timeline, continued.timeline);
});

test("a history with a removal and a crop path is 1.3.0 in either order, and undo returns", () => {
  const start = Timeline.restore(snapshot());
  const reframe = (timeline: Timeline) =>
    ReframeTimeline(id(500), timeline.id, {
      aspect: "9:16",
      clips: timeline.tracks
        .flatMap((t) => t.clips)
        .filter((c) => c.kind === "video")
        .map((c, i) => ({
          clipId: c.id,
          effectId: id(501 + i),
          reframe: planReframe({
            track: null,
            inPoint: c.inPoint,
            outPoint: c.outPoint,
            aspect: "9:16",
            frameRate: timeline.composition.frameRate,
            noSubject: "blur",
          }),
        })),
    });
  const remove = (timeline: Timeline) => propose(timeline, three);
  for (const [steps, first] of [
    [[remove, reframe], "1.2.0"],
    [[reframe, remove], "1.3.0"],
  ] as const) {
    const bus = new CommandBus(start);
    bus.apply(steps[0](bus.timeline));
    assert.equal(bus.commandLog().schemaVersion, first);
    const between = bus.timeline.toSnapshot();
    bus.apply(steps[1](bus.timeline));
    const edited = bus.timeline.toSnapshot(),
      video = edited.tracks[0]!.clips;
    // Every piece keeps exactly one path, which covers its part of the source.
    assert.equal(video.length, 4);
    for (const c of video) {
      const paths = c.effects.flatMap((e) => (e.kind === "reframe" ? [e.value] : []));
      assert.equal(paths.length, 1);
      assert.ok(reframeCovers(paths[0]!, BigInt(c.inPoint), BigInt(c.outPoint)));
    }
    const history = JSON.parse(bus.serializeHistory()),
      log = JSON.parse(JSON.stringify(bus.commandLog()));
    assert.deepEqual([history.schemaVersion, log.schemaVersion], ["1.3.0", "1.3.0"]);
    for (const schemaVersion of [1, "1.1.0", "1.2.0", "9.9.9"]) {
      assert.throws(() => CommandBus.restoreHistory({ ...history, schemaVersion }));
      assert.throws(() => parseCommandLog({ ...log, schemaVersion }));
    }
    assert.deepEqual(replay(start, log).toSnapshot(), edited);
    const restored = CommandBus.restoreHistory(history);
    assert.equal(restored.serializeHistory(), bus.serializeHistory());
    assert.deepEqual(restored.undo().toSnapshot(), between);
    assert.deepEqual(restored.undo().toSnapshot(), snapshot());
    restored.redo();
    assert.deepEqual(restored.redo().toSnapshot(), edited);
  }
});

test("malformed or impossible removals are rejected without changing anything", () => {
  const start = Timeline.restore(snapshot()),
    valid = JSON.parse(JSON.stringify(propose(start, three))) as RemoveRangesCommand;
  type Draft = { payload: Record<string, unknown> & { removals: Record<string, unknown>[] } };
  const change = (mutate: (draft: Draft) => void) => {
    const draft = structuredClone(valid) as unknown as Draft;
    mutate(draft);
    return draft;
  };
  for (const malformed of [
    change((d) => (d.payload.removals = [])),
    change((d) => (d.payload.removals = Array.from({ length: 101 }, () => d.payload.removals[0]!))),
    change((d) => d.payload.removals.reverse()),
    change((d) => (d.payload.removals[1]!.startUs = d.payload.removals[0]!.endUs)),
    change((d) => (d.payload.removals[0]!.endUs = d.payload.removals[0]!.startUs)),
    change((d) => (d.payload.removals[0]!.startUs = "-1")),
    change((d) => (d.payload.removals[0]!.requested = [])),
    change((d) => (d.payload.removals[0]!.reason = "because")),
    change((d) => (d.payload.skipped = [{ startUs: "3", endUs: "4", source: "music" }])),
    change((d) => (d.payload.skipped = [{ startUs: "4", endUs: "4", source: "filler" }])),
    change((d) => (d.payload.skipped = Array(101).fill({ startUs: "3", endUs: "4" }))),
    change((d) => delete d.payload.skipped),
    { ...valid, schemaVersion: 1 },
    { ...valid, schemaVersion: 2 },
  ])
    assert.throws(() => parseCommand(malformed));
  const bus = new CommandBus(start),
    before = bus.serializeHistory();
  for (const impossible of [
    change((d) => (d.payload.clipId = id(99))),
    change((d) => (d.payload.removals[0]!.startUs = "999999")),
    change((d) => (d.payload.removals[2]!.endUs = "11000001")),
    change((d) => (d.payload.removals[0]!.fragments = [])),
    change((d) => (d.payload.removals[0]!.fragments = d.payload.removals[1]!.fragments)),
    change((d) => (d.payload.skipped = [{ startUs: "0", endUs: "2000000", source: "filler" }])),
    change((d) => (d.payload.skipped = [{ startUs: "3", endUs: "12000001", source: "filler" }])),
  ]) {
    parseCommand(impossible);
    assert.throws(() => bus.apply(impossible));
    assert.equal(bus.serializeHistory(), before);
  }
  assert.throws(
    () =>
      proposeRangeRemoval(start, {
        commandId: id(100),
        clipId: id(99),
        ranges: three,
        words: null,
        paddingUs: 0n,
        minimumClipUs: 200000n,
        identify: identities(1000),
      }),
    /media clip/,
  );
});

test("a removal equals the same cuts as separate deletions, for any set of ranges", () => {
  const start = Timeline.restore(snapshot());
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.integer({ min: 50, max: 299 }), fc.integer({ min: 1, max: 40 })), {
        minLength: 1,
        maxLength: 12,
      }),
      (cuts) => {
        // Whole 40 ms frames inside the clip's source window.
        const ranges = cuts.map(([from, length]) =>
          range(from * 40000, Math.min(300, from + length) * 40000),
        );
        let command: RemoveRangesCommand;
        try {
          command = propose(start, ranges) as RemoveRangesCommand;
        } catch {
          return; // Nothing can be removed safely, e.g. the whole clip was requested.
        }
        const applied = applyCommand(start, command),
          bus = new CommandBus(start);
        const width = command.payload.removals.reduce(
          (sum, r) => sum + BigInt(r.endUs) - BigInt(r.startUs),
          0n,
        );
        assert.equal(applied.timeline.composition.durationUs, 11000000n - width);
        for (const [index, r] of [...command.payload.removals.entries()].reverse())
          bus.apply({
            schemaVersion: 1,
            id: id(200 + index),
            timelineId: id(1),
            type: "DeleteRange",
            payload: { startUs: r.startUs, endUs: r.endUs, fragments: r.fragments },
          });
        assert.deepEqual(applied.timeline.toSnapshot(), bus.timeline.toSnapshot());
        assert.deepEqual(applied.inverse.restore, snapshot());
        assert.deepEqual(RemoveRanges(command.id, command.timelineId, command.payload), command);
      },
    ),
    { seed: 309, numRuns: 200 },
  );
}, 30_000);
