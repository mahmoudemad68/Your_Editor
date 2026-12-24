import assert from "node:assert/strict";
import { test } from "vitest";
import fc from "fast-check";
import { createUuidV7 } from "../../kernel/id.js";
import { DomainError } from "../../kernel/error.js";
import {
  AUDIO_MIX_LIMITS,
  mergeSpeechRegions,
  planMusicClips,
  restoreAudioMix,
  type AudioMixV1,
  type MusicPlacement,
} from "./audio-mix.js";
import {
  AddMusic,
  CommandBus,
  SetAudioMix,
  applyCommand,
  parseCommand,
  parseCommandLog,
  replay,
} from "./commands.js";
import { proposeRangeRemoval } from "./range-removal-command.js";
import { Timeline, timelineVersion, type TimelineSnapshot } from "./timeline.js";

const id = (n: number) => createUuidV7(1700000000000 + n, new Uint8Array(10).fill(n % 256));
const VOICE = id(3),
  MUSIC = id(30),
  BED = id(31);
const snapshot = (): TimelineSnapshot => ({
  id: id(1),
  projectId: id(2),
  createdAt: "0",
  composition: {
    width: 320,
    height: 180,
    frameRate: { numerator: "25", denominator: "1" },
    durationUs: "10000000",
  },
  sources: [{ id: VOICE, kind: "video", durationUs: "20000000" }],
  tracks: [
    {
      id: id(4),
      timelineId: id(1),
      kind: "video",
      transitions: [],
      clips: [
        {
          id: id(10),
          trackId: id(4),
          kind: "video",
          inPoint: "0",
          outPoint: "10000000",
          timelineStartUs: "0",
          sourceId: VOICE,
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: 0,
          effects: [],
        },
      ],
    },
  ],
});
const mix = (change: (m: AudioMixV1) => void = () => undefined): AudioMixV1 => {
  const value: AudioMixV1 = {
    schemaVersion: "1.0.0",
    voiceGainDb: 2,
    music: {
      trackId: BED,
      gainDb: -6,
      fadeInUs: "500000",
      fadeOutUs: "1000000",
      ducking: {
        separationDb: 18,
        attackUs: "120000",
        releaseUs: "400000",
        speech: [
          {
            assetId: VOICE,
            sourceSha256: "a".repeat(64),
            documentSha256: "b".repeat(64),
            regions: [
              { startUs: "1000000", endUs: "3000000" },
              { startUs: "5000000", endUs: "6000000" },
            ],
          },
        ],
      },
    },
  };
  change(value);
  return value;
};
const music = (
  options: { source?: string; track?: string; clips?: number; command?: number } = {},
) => {
  const { source = MUSIC, track = BED, clips = 40, command = 100 } = options;
  return AddMusic(id(command), id(1), {
    source: { id: source, kind: "audio", durationUs: "4000000" },
    clips: planMusicClips({
      sourceStartUs: 0n,
      sourceEndUs: 4000000n,
      startUs: 0n,
      endUs: 10000000n,
      loop: true,
      frameRate: { numerator: 25n, denominator: 1n },
      identify: (n) => id(clips + n),
    }),
    mix: mix((m) => (m.music!.trackId = track)),
  });
};

test("adding music lays a looped bed on its own track and undoes in one step", () => {
  const start = Timeline.restore(snapshot()),
    bus = new CommandBus(start),
    edited = bus.apply(music()),
    s = edited.toSnapshot();
  assert.equal(timelineVersion(start), 1);
  assert.equal(timelineVersion(edited), "1.4.0");
  assert.deepEqual(
    s.sources.map((v) => v.id),
    [VOICE, MUSIC],
  );
  const bed = s.tracks.at(-1)!;
  assert.equal(bed.id, BED);
  assert.equal(bed.kind, "audio");
  assert.deepEqual(
    bed.clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    [
      ["0", "0", "4000000"],
      ["4000000", "0", "4000000"],
      ["8000000", "0", "2000000"],
    ],
  );
  assert.deepEqual(s.audioMixV1, mix());
  assert.deepEqual(Timeline.restore(s).toSnapshot(), s);
  assert.deepEqual(bus.undo().toSnapshot(), start.toSnapshot());
  assert.deepEqual(bus.redo().toSnapshot(), s);
});

test("a second bed replaces the first with its source, and keeps a source others use", () => {
  const first = applyCommand(Timeline.restore(snapshot()), music()).timeline;
  const second = applyCommand(
    first,
    music({ source: id(50), track: id(51), clips: 60, command: 101 }),
  ).timeline.toSnapshot();
  assert.deepEqual(
    second.tracks.map((t) => t.id),
    [id(4), id(51)],
  );
  assert.deepEqual(
    second.sources.map((s) => s.id),
    [VOICE, id(50)],
  );
  // The sound of the edited video itself as music: replacing it must not remove the video.
  const own = AddMusic(id(102), id(1), {
    source: { id: VOICE, kind: "video", durationUs: "20000000" },
    clips: [{ clipId: id(70), inPoint: "0", outPoint: "1000000", timelineStartUs: "0" }],
    mix: mix(),
  });
  const reused = applyCommand(Timeline.restore(snapshot()), own).timeline;
  assert.equal(reused.sources.length, 1);
  assert.equal(
    applyCommand(reused, music({ track: id(51), command: 103 })).timeline.sources.length,
    2,
  );
});

test("the mix changes without moving the bed, and removing it needs the bed gone", () => {
  const edited = applyCommand(Timeline.restore(snapshot()), music()).timeline;
  const louder = mix((m) => {
    m.voiceGainDb = 0;
    m.music!.ducking = null;
  });
  const next = applyCommand(edited, SetAudioMix(id(110), id(1), { mix: louder })).timeline;
  assert.deepEqual(next.audioMixV1, louder);
  assert.deepEqual(next.toSnapshot().tracks, edited.toSnapshot().tracks);
  for (const other of [mix((m) => (m.music!.trackId = id(51))), mix((m) => (m.music = null))])
    assert.throws(
      () => applyCommand(edited, SetAudioMix(id(111), id(1), { mix: other })),
      DomainError,
    );
  // Without music, the voice level alone is a mix.
  const voice = mix((m) => (m.music = null));
  assert.deepEqual(
    applyCommand(
      Timeline.restore(snapshot()),
      SetAudioMix(id(112), id(1), { mix: voice }),
    ).timeline.toSnapshot().audioMixV1,
    voice,
  );
});

test("speech evidence keeps its source time when a later cut moves the speech", () => {
  const bus = new CommandBus(Timeline.restore(snapshot()));
  bus.apply(music());
  const before = bus.timeline.toSnapshot();
  const edited = bus.apply(
    proposeRangeRemoval(bus.timeline, {
      commandId: id(120),
      clipId: id(10),
      ranges: [{ startUs: 3000000n, endUs: 5000000n, source: "explicit" }],
      words: null,
      paddingUs: 0n,
      minimumClipUs: 200000n,
      identify: (() => {
        const known = new Map<string, string>();
        return (label: string) => {
          if (!known.has(label)) known.set(label, id(130 + known.size));
          return known.get(label)!;
        };
      })(),
    }),
  );
  assert.equal(edited.composition.durationUs, 8000000n);
  assert.deepEqual(edited.audioMixV1, before.audioMixV1);
  // The music is cut at the same place, so it stays as long as the picture.
  const bed = edited.toSnapshot().tracks.find((t) => t.id === BED)!;
  assert.deepEqual(
    bed.clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    [
      ["0", "0", "3000000"],
      ["3000000", "1000000", "4000000"],
      ["6000000", "0", "2000000"],
    ],
  );
  assert.deepEqual(CommandBus.restoreHistory(JSON.parse(bus.serializeHistory())).timeline, edited);
});

test("commands and logs with a mix need the new versions", () => {
  const command = music();
  assert.equal(command.schemaVersion, 5);
  assert.throws(() => parseCommand({ ...command, schemaVersion: 4 }), DomainError);
  const start = Timeline.restore(snapshot()),
    bus = new CommandBus(start);
  bus.apply(command);
  const log = JSON.parse(JSON.stringify(bus.commandLog()));
  assert.equal(log.schemaVersion, "1.4.0");
  assert.deepEqual(replay(start, log).toSnapshot(), bus.timeline.toSnapshot());
  assert.throws(() => parseCommandLog({ ...log, schemaVersion: "1.3.0" }), DomainError);
});

test("adding music refuses a bed that does not fit", () => {
  const start = Timeline.restore(snapshot()),
    good = music();
  if (good.type !== "AddMusic") throw new Error("fixture");
  type Payload = typeof good.payload;
  const { payload } = good;
  const changed = (change: (p: Payload) => void) => {
    const copy = { ...good, payload: structuredClone(payload) };
    change(copy.payload);
    return () => applyCommand(start, copy);
  };
  for (const change of [
    (p) => (p.clips.at(-1)!.outPoint = "3000000"),
    (p) => (p.clips = []),
    (p) => (p.clips[1]!.timelineStartUs = "3000000"),
    (p) => (p.clips[0]!.outPoint = "5000000"),
    (p) => (p.mix.music = null),
    (p) => (p.source.kind = "image" as never),
    (p) => (p.source = { id: VOICE, kind: "video", durationUs: "5000000" }),
    (p) => (p.mix.music!.ducking!.speech[0]!.assetId = id(99)),
    (p) => (p.mix.music!.ducking!.speech[0]!.regions[1]!.endUs = "20000001"),
  ] as ((p: Payload) => void)[])
    assert.throws(changed(change), DomainError);
});

test("a mix is a closed, bounded document", () => {
  const max = AUDIO_MIX_LIMITS.maxSpeechRegions;
  const regions = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      startUs: String(i * 1000),
      endUs: String(i * 1000 + 500),
    }));
  restoreAudioMix(mix((m) => (m.music!.ducking!.speech[0]!.regions = regions(max))));
  restoreAudioMix(mix((m) => (m.music!.ducking!.speech[0]!.regions = [])));
  for (const change of [
    (m) => (m.music.ducking.separationDb = 11.9),
    (m) => (m.music.ducking.separationDb = 41),
    (m) => (m.music.gainDb = 13),
    (m) => (m.voiceGainDb = Number.NaN),
    (m) => (m.music.fadeInUs = "30000001"),
    (m) => (m.music.fadeInUs = 1),
    (m) => (m.music.ducking.attackUs = "0"),
    (m) => (m.music.ducking.releaseUs = "5000001"),
    (m) => (m.music.ducking.speech = []),
    (m) => m.music.ducking.speech.push(m.music.ducking.speech[0]),
    (m) => (m.music.ducking.speech[0].regions = regions(max + 1)),
    (m) => m.music.ducking.speech[0].regions.reverse(),
    (m) => (m.music.ducking.speech[0].regions[0].endUs = "5000000"),
    (m) => (m.music.ducking.speech[0].sourceSha256 = "A".repeat(64)),
    (m) => (m.schemaVersion = "1.0.1"),
    (m) => (m.command = "volume=20"),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ] as ((m: any) => void)[])
    assert.throws(() => restoreAudioMix(mix(change)), DomainError);
});

const region = (startUs: number, endUs: number) => ({
  startUs: String(startUs),
  endUs: String(endUs),
});
test("merging closes the smallest gaps, only as many as needed, and never uncovers speech", () => {
  const speech = [
    region(900, 1000),
    region(0, 100),
    region(100, 200),
    region(250, 300),
    region(600, 700),
  ];
  assert.deepEqual(mergeSpeechRegions(speech, 9), [
    region(0, 200),
    region(250, 300),
    region(600, 700),
    region(900, 1000),
  ]);
  assert.deepEqual(mergeSpeechRegions(speech, 2), [region(0, 300), region(600, 1000)]);
  assert.deepEqual(mergeSpeechRegions([], 2), []);
  assert.throws(() => mergeSpeechRegions(speech, 0), DomainError);
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.nat(100000), fc.integer({ min: 1, max: 5000 })), { maxLength: 60 }),
      fc.integer({ min: 1, max: 12 }),
      (spans, limit) => {
        const merged = mergeSpeechRegions(
          spans.map(([at, length]) => region(at, at + length)),
          limit,
        );
        assert.ok(merged.length <= limit);
        for (const [at, length] of spans)
          assert.ok(merged.some((r) => Number(r.startUs) <= at && Number(r.endUs) >= at + length));
        merged
          .slice(1)
          .forEach((r, i) => assert.ok(Number(r.startUs) - Number(merged[i]!.endUs) > 0));
      },
    ),
  );
});

test("a bed is trimmed or repeated on whole frames and never leaves its source", () => {
  const place = (change: Partial<MusicPlacement>) =>
    planMusicClips({
      sourceStartUs: 1000000n,
      sourceEndUs: 5000000n,
      startUs: 0n,
      endUs: 3000000n,
      loop: true,
      frameRate: { numerator: 30000n, denominator: 1001n },
      identify: (n) => id(200 + n),
      ...change,
    });
  assert.deepEqual(place({}), [
    { clipId: id(200), inPoint: "1000000", outPoint: "4000000", timelineStartUs: "0" },
  ]);
  assert.equal(place({ endUs: 9000000n, loop: false }).length, 1);
  assert.throws(() => place({ sourceEndUs: 1020000n }), DomainError);
  assert.throws(() => place({ sourceEndUs: 1040000n, endUs: 60000000n }), DomainError);
  assert.throws(() => place({ endUs: 0n }), DomainError);
  fc.assert(
    fc.property(
      fc.integer({ min: 200000, max: 9000000 }),
      fc.integer({ min: 40000, max: 12000000 }),
      fc.constantFrom([24n, 1n], [25n, 1n], [30000n, 1001n], [60n, 1n]),
      (length, end, [numerator, denominator]) => {
        const rate = { numerator: numerator!, denominator: denominator! },
          sourceEndUs = 1000000n + BigInt(length);
        const clips = place({ sourceEndUs, endUs: BigInt(end), frameRate: rate });
        let covered = 0n;
        for (const c of clips) {
          const start = BigInt(c.timelineStartUs);
          assert.ok(BigInt(c.outPoint) <= sourceEndUs && BigInt(c.inPoint) === 1000000n);
          // At most rounding between two repetitions, never an overlap.
          assert.ok(start >= covered && start - covered <= 1n);
          covered = start + BigInt(c.outPoint) - BigInt(c.inPoint);
        }
        assert.ok(BigInt(end) - covered <= 1n && covered <= BigInt(end));
      },
    ),
  );
});
