/** US-407 with US-314: one timeline that has font roles and an audio mix. */
import { expect, it } from "vitest";
import { projectId, userId } from "./kernel/id.js";
import { deserializeProject, serializeProject } from "./project-document.js";
import { Project } from "./modules/projects/project.js";
import { planMusicClips, type AudioMixV1 } from "./modules/editing/audio-mix.js";
import {
  AddMusic,
  CommandBus,
  SetAudioMix,
  SetFontRole,
  applyInverse,
  replay,
  type EditCommand,
} from "./modules/editing/commands.js";
import { proposeRangeRemoval } from "./modules/editing/range-removal-command.js";
import { Clip, Timeline, Track, timelineVersion } from "./modules/editing/timeline.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [T, VOICE, MUSIC, BED, FONT] = [id(1), id(4), id(30), id(31), id(50)];
const rate = { numerator: 25n, denominator: 1n };
const plain = new Timeline(T, id(2), "0", {
  composition: { width: 320, height: 180, frameRate: rate, durationUs: 8000000n },
  sources: [{ id: VOICE, kind: "video", durationUs: "8000000" }],
  tracks: [
    new Track(id(3), T, "video", [new Clip(id(5), id(3), "0", "8000000", { sourceId: VOICE })]),
  ],
});
const mix = (voiceGainDb: number): AudioMixV1 => ({
  schemaVersion: "1.0.0",
  voiceGainDb,
  music: {
    trackId: BED,
    gainDb: -6,
    fadeInUs: "0",
    fadeOutUs: "1000000",
    ducking: {
      separationDb: 18,
      attackUs: "100000",
      releaseUs: "400000",
      speech: [
        {
          assetId: VOICE,
          sourceSha256: "a".repeat(64),
          documentSha256: "b".repeat(64),
          regions: [{ startUs: "1000000", endUs: "3000000" }],
        },
      ],
    },
  },
});
const music = AddMusic(id(10), T, {
    source: { id: MUSIC, kind: "audio", durationUs: "3000000" },
    clips: planMusicClips({
      sourceStartUs: 0n,
      sourceEndUs: 3000000n,
      startUs: 0n,
      endUs: 8000000n,
      loop: true,
      frameRate: rate,
      identify: (n) => id(40 + n),
    }),
    mix: mix(0),
  }),
  captions = SetFontRole(id(11), T, { role: "captions", fontId: FONT }),
  louder = SetAudioMix(id(12), T, { mix: mix(3) }),
  titles = SetFontRole(id(13), T, { role: "titles", fontId: "cairo" });
const project = Project.create(projectId(id(2)), "Both", userId(id(9)), 0n);

for (const { name, commands, versions } of [
  {
    name: "the mix first",
    commands: [music, captions, louder, titles],
    versions: [1, "1.4.0", "1.5.0", "1.5.0", "1.5.0"],
  },
  {
    name: "the font first",
    commands: [captions, music, titles, louder],
    versions: [1, "1.5.0", "1.5.0", "1.5.0", "1.5.0"],
  },
] satisfies { name: string; commands: EditCommand[]; versions: unknown[] }[])
  it(`a timeline takes font roles and an audio mix, and undo crosses both: ${name}`, () => {
    const bus = new CommandBus(plain),
      states = [plain];
    for (const command of commands) states.push(bus.apply(command));
    expect(states.map(timelineVersion)).toEqual(versions);
    expect(bus.timeline.toSnapshot()).toMatchObject({
      audioMixV1: mix(3),
      fontRolesV1: { captions: FONT, titles: "cairo" },
    });

    // Every state is a document of exactly its version, and comes back unchanged.
    for (const state of states) {
      const json = serializeProject(project, state),
        read = deserializeProject(json);
      expect(JSON.parse(json).schemaVersion).toBe(timelineVersion(state));
      expect(serializeProject(read.project, read.timeline)).toBe(json);
    }

    // A command keeps its own version. An inverse has the version of the newer side.
    const history = JSON.parse(bus.serializeHistory());
    expect(history.schemaVersion).toBe("1.5.0");
    expect(
      history.entries.map((e: { inverse: { schemaVersion: unknown } }) => e.inverse.schemaVersion),
    ).toEqual(versions.slice(1));
    expect(() => CommandBus.restoreHistory({ ...history, schemaVersion: "1.4.0" })).toThrow();
    expect(replay(plain, bus.commandLog()).toSnapshot()).toEqual(bus.timeline.toSnapshot());

    // Undo and redo step through the same states, also in a history that was stored and read.
    const stored = CommandBus.restoreHistory(history);
    for (const walk of [bus, stored]) {
      for (const state of states.slice(0, -1).reverse())
        expect(walk.undo().toSnapshot()).toEqual(state.toSnapshot());
      for (const state of states.slice(1))
        expect(walk.redo().toSnapshot()).toEqual(state.toSnapshot());
    }
  });

it("a 1.4.0 history from before font roles is read, and goes to 1.5.0 with the first role", () => {
  const before = new CommandBus(plain);
  before.apply(music);
  const history = JSON.parse(before.serializeHistory());
  expect(history.schemaVersion).toBe("1.4.0");
  const bus = CommandBus.restoreHistory(history);
  // Reading alone changes nothing.
  expect(JSON.parse(bus.serializeHistory())).toEqual(history);
  bus.apply(captions);
  expect(JSON.parse(bus.serializeHistory()).schemaVersion).toBe("1.5.0");
  expect(bus.undo().toSnapshot()).toEqual(before.timeline.toSnapshot());
  expect(timelineVersion(bus.timeline)).toBe("1.4.0");
});

it("a mix command on a timeline with font roles needs 1.5.0 for its inverse, not for its log", () => {
  const start = replay(plain, { schemaVersion: "1.5.0", timelineId: T, commands: [captions] }),
    bus = new CommandBus(start);
  bus.apply(music);
  expect(bus.commandLog().schemaVersion).toBe("1.4.0");
  const { inverse } = bus.history[0]!;
  expect(inverse.schemaVersion).toBe("1.5.0");
  expect(() => applyInverse(bus.timeline, { ...inverse, schemaVersion: "1.4.0" })).toThrow();
  expect(applyInverse(bus.timeline, inverse).toSnapshot()).toEqual(start.toSnapshot());
  expect(JSON.parse(bus.serializeHistory()).schemaVersion).toBe("1.5.0");
});

it("removing a range keeps the font roles and the mix", () => {
  const bus = new CommandBus(plain);
  for (const command of [music, captions]) bus.apply(command);
  const before = bus.timeline,
    ids = new Map<string, string>();
  const edited = bus.apply(
    proposeRangeRemoval(before, {
      commandId: id(20),
      clipId: id(5),
      ranges: [{ startUs: 3000000n, endUs: 5000000n, source: "explicit" }],
      words: null,
      paddingUs: 0n,
      minimumClipUs: 200000n,
      identify: (label) => {
        if (!ids.has(label)) ids.set(label, id(60 + ids.size));
        return ids.get(label)!;
      },
    }),
  );
  expect(edited.composition.durationUs).toBe(6000000n);
  expect(edited.fontRolesV1).toEqual(before.fontRolesV1);
  expect(edited.audioMixV1).toEqual(before.audioMixV1);
  expect(CommandBus.restoreHistory(bus.serializeHistory()).timeline).toEqual(edited);
  expect(bus.undo().toSnapshot()).toEqual(before.toSnapshot());
});
