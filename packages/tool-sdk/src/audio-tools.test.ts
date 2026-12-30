import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  AUDIO_MIX_LIMITS,
  Clip,
  CommandBus,
  Timeline,
  Track,
  applyCommand,
  applyInverse,
  frameRate,
  type EditCommand,
  type SpeechRegion,
} from "@editagent/domain";
import type { Pool } from "pg";
import { registerAudioTools, type AudioEvidenceReader } from "./audio-tools.js";
import { ToolExecutor, validateCommands, type ToolAuthority, type ToolCall } from "./executor.js";
import { registerFontTools } from "./font-tools.js";
import { PostgresAudioEvidence } from "./infrastructure/audio-evidence.js";
import { ToolRegistry } from "./registry.js";
import { MemoryAudit, ids, recordedAnalysis } from "./test-support.js";
import { ToolError, contentHash } from "./validation.js";
import { registerZoomTool } from "./zoom-tool.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [speaker, guest, song] = [id(1), id(2), id(3)];
/** Two speakers one after the other, 20 s. */
const fixture = () =>
  new Timeline(ids.timeline, ids.project, "0", {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: frameRate(25n, 1n),
      durationUs: 20000000n,
    },
    sources: [speaker, guest].map((source) => ({
      id: source,
      kind: "video" as const,
      durationUs: "10000000",
    })),
    tracks: [
      new Track(
        ids.track,
        ids.timeline,
        "video",
        [speaker, guest].map(
          (sourceId, i) =>
            new Clip(id(10 + i), ids.track, "0", "10000000", {
              sourceId,
              timelineStartUs: String(i * 10000000),
            }),
        ),
      ),
    ],
  });
const region = (startUs: number, endUs: number): SpeechRegion => ({
  startUs: String(startUs),
  endUs: String(endUs),
});
function setup(
  options: {
    timeline?: Timeline;
    regions?: SpeechRegion[];
    durationUs?: string;
    onRead?: () => void;
  } = {},
) {
  let timeline = options.timeline ?? fixture();
  const denied = new Set<string>(),
    asked: string[] = [];
  const authority: ToolAuthority = {
    authorize: async (call, permissions) => {
      if (call.resource.kind === "asset") asked.push(`${call.resource.id} ${permissions.join()}`);
      if (call.callerId !== ids.owner || denied.has(call.resource.id))
        throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const evidence: AudioEvidenceReader = {
    music: async (project, asset) => {
      assert.deepEqual([project, asset], [ids.project, song]);
      return { kind: "video", durationUs: "6000000" };
    },
    speech: async (project, _asset, sourceSha256, analysisSha256) => {
      assert.deepEqual(
        [project, sourceSha256, analysisSha256],
        [ids.project, "a".repeat(64), "b".repeat(64)],
      );
      options.onRead?.();
      return {
        durationUs: options.durationUs ?? "10000000",
        regions: options.regions ?? [
          region(0, 1000000),
          region(1300000, 2000000),
          region(5000000, 6000000),
        ],
      };
    },
  };
  const registry = new ToolRegistry();
  registerAudioTools(registry, authority, evidence);
  registerFontTools(registry, authority);
  registerZoomTool(registry, authority, {
    read: async () => assert.fail("The zooms here name no subject track"),
  });
  return {
    denied,
    asked,
    authority,
    registry,
    executor: new ToolExecutor(registry, authority, new MemoryAudit()),
    timeline: () => timeline,
    commit: (command: EditCommand) => (timeline = applyCommand(timeline, command).timeline),
  };
}
const speech = (...assets: string[]) =>
  assets.map((assetId) => ({
    assetId,
    sourceSha256: "a".repeat(64),
    analysisSha256: "b".repeat(64),
  }));
const levels = {
  voiceGainDb: 1.5,
  musicGainDb: -8,
  fadeInUs: "500000",
  fadeOutUs: "2000000",
  separationDb: 18,
  attackUs: "120000",
  releaseUs: "400000",
  speech: speech(speaker),
};
const base = {
  version: "2.0.0",
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline", id: ids.timeline },
} as const;
const addMusic = (change: object = {}): ToolCall => ({
  ...base,
  name: "editing.add-music",
  input: {
    assetId: song,
    sourceStartUs: "1000000",
    sourceEndUs: "6000000",
    startUs: "0",
    endUs: "20000000",
    fit: "loop",
    ...levels,
    ...change,
  },
});
const mixAudio = (change: object = {}): ToolCall => ({
  ...base,
  name: "editing.mix-audio",
  input: { ...levels, ...change },
});
const refused = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;

test("add-music proposes one deterministic, undoable bed ducked under detected speech", async () => {
  const s = setup(),
    before = s.timeline().toSnapshot(),
    first = await s.executor.executeWithIdentity(id(100), addMusic(), "no_run"),
    second = await setup().executor.executeWithIdentity(id(100), addMusic(), "no_run");
  assert.deepEqual(first.commands, second.commands);
  assert.deepEqual(s.timeline().toSnapshot(), before, "The proposal itself changes nothing");
  const output = first.output as { basisSha256: string; unanalyzedAssetIds: string[] };
  assert.equal(output.basisSha256, contentHash(before));
  // The guest is heard as well, but nobody named evidence for them.
  assert.deepEqual(output.unanalyzedAssetIds, [guest]);
  const [command] = first.commands;
  assert.ok(command?.type === "AddMusic");
  const { clips, mix, source } = command.payload;
  assert.deepEqual(source, { id: song, kind: "video", durationUs: "6000000" });
  assert.deepEqual(
    clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    ["0", "5000000", "10000000", "15000000"].map((at) => [at, "1000000", "6000000"]),
  );
  // Every detected region keeps its own level, however short the gap to the next one.
  assert.deepEqual(mix.music?.ducking?.speech, [
    {
      assetId: speaker,
      sourceSha256: "a".repeat(64),
      documentSha256: "b".repeat(64),
      regions: [region(0, 1000000), region(1300000, 2000000), region(5000000, 6000000)],
    },
  ]);
  const applied = applyCommand(s.timeline(), command);
  assert.deepEqual(applyInverse(applied.timeline, applied.inverse).toSnapshot(), before);
  assert.ok(s.asked.includes(`${song} project.read,asset.read`));
  assert.ok(s.asked.includes(`${speaker} project.read,asset.read,analysis.read`));
});

test("mix-audio changes the current bed, and without one only the voice", async () => {
  const s = setup(),
    added = await s.executor.executeWithIdentity(id(100), addMusic(), "no_run");
  s.commit(added.commands[0]!);
  const tracks = s.timeline().toSnapshot().tracks;
  const result = await s.executor.executeWithIdentity(
    id(101),
    mixAudio({ musicGainDb: -20, speech: speech(speaker, guest) }),
    "no_run",
  );
  assert.deepEqual(
    (result.output as { unanalyzedAssetIds: string[] }).unanalyzedAssetIds,
    [],
    "The music itself is not a voice",
  );
  s.commit(result.commands[0]!);
  assert.deepEqual(s.timeline().toSnapshot().tracks, tracks);
  assert.equal(s.timeline().audioMixV1?.music?.gainDb, -20);
  assert.equal(s.timeline().audioMixV1?.music?.ducking?.speech.length, 2);

  const plain = setup();
  await assert.rejects(
    plain.executor.executeWithIdentity(id(102), mixAudio(), "no_run"),
    refused("invalid_input"),
  );
  const voice = await plain.executor.executeWithIdentity(
    id(103),
    mixAudio({ speech: [] }),
    "no_run",
  );
  plain.commit(voice.commands[0]!);
  assert.deepEqual(plain.timeline().audioMixV1, {
    schemaVersion: "1.0.0",
    voiceGainDb: 1.5,
    music: null,
  });
});

test("the audio, font and zoom tools edit one timeline, and undo crosses all of them", async () => {
  const s = setup(),
    font = id(50),
    bus = new CommandBus(s.timeline()),
    states = [s.timeline().toSnapshot()];
  const setFont: ToolCall = {
    ...base,
    name: "editing.set-font-role",
    version: "1.0.0",
    input: { role: "captions", fontId: font },
  };
  // On the clip of the guest, whom no other call here names.
  const zoom: ToolCall = {
    ...base,
    name: "editing.add-zoom",
    version: "1.0.0",
    input: {
      clipId: id(11),
      startUs: "1000000",
      endUs: "3000000",
      easeInUs: "0",
      easeOutUs: "500000",
      easing: "ease-out",
      intensity: 1.5,
      subjects: [],
    },
  };
  const commands: EditCommand[] = [],
    calls = [addMusic(), setFont, zoom, mixAudio({ musicGainDb: -20 })];
  for (const [n, call] of calls.entries()) {
    const [command] = (await s.executor.executeWithIdentity(id(100 + n), call, "no_run")).commands;
    commands.push(command!);
    s.commit(command!);
    states.push(bus.apply(command).toSnapshot());
  }
  assert.deepEqual(bus.timeline.toSnapshot(), s.timeline().toSnapshot());
  assert.equal(bus.timeline.audioMixV1?.music?.gainDb, -20);
  assert.deepEqual(bus.timeline.fontRolesV1, { captions: font });
  assert.equal(bus.timeline.tracks[0]?.clips[1]?.effects[0]?.zoom?.intensity, 1.5);
  assert.deepEqual(
    commands.map((c) => c.schemaVersion),
    [5, 6, 7, 5],
  );
  for (const state of states.slice(0, -1).reverse())
    assert.deepEqual(bus.undo().toSnapshot(), state);
  for (const state of states.slice(1)) assert.deepEqual(bus.redo().toSnapshot(), state);

  // One proposal with all kinds of command is checked for the font and for every asset.
  const tool = s.registry.lookup("editing.set-font-role", "1.0.0"),
    fresh = setup();
  const check = () => validateCommands(tool, { commands }, setFont, fresh.authority);
  assert.equal((await check()).length, 4);
  for (const lost of [font, song, speaker, guest]) {
    fresh.denied.add(lost);
    await assert.rejects(check(), refused("denied"));
    fresh.denied.delete(lost);
  }
});

test("the busiest speech and the shortest loop still fit one command", async () => {
  const regions = Array.from({ length: 5000 }, (_, i) => region(i * 2000, i * 2000 + 1000));
  const s = setup({ regions }),
    result = await s.executor.executeWithIdentity(
      id(100),
      addMusic({
        sourceStartUs: "0",
        sourceEndUs: "160000",
        attackUs: "5000",
        releaseUs: "5000",
        speech: speech(speaker, guest),
      }),
      "no_run",
    );
  const [command] = result.commands;
  assert.ok(command?.type === "AddMusic");
  assert.equal(command.payload.clips.length, 125);
  const wide = setup({
      regions: Array.from({ length: 800 }, (_, i) => region(i * 12000, i * 12000 + 1500 - (i % 7))),
    }),
    capped = await wide.executor.executeWithIdentity(
      id(100),
      addMusic({ attackUs: "5000", releaseUs: "5000", speech: speech(speaker, guest) }),
      "no_run",
    ),
    [merged] = capped.commands;
  assert.ok(merged?.type === "AddMusic");
  const found = merged.payload.mix.music!.ducking!.speech.map((x) => x.regions.length);
  assert.ok(found.every((n) => n > 0 && n <= AUDIO_MIX_LIMITS.maxSpeechRegions / 2));
});

test("refuses arguments outside the closed schema", async () => {
  for (const change of [
    { separationDb: 11 },
    { voiceGainDb: 13 },
    { musicGainDb: "-8" },
    { fit: "stretch" },
    { attackUs: "-1" },
    { fadeInUs: 0 },
    { assetId: "../../etc/passwd" },
    { url: "https://example.test/song.mp3" },
    { filter: "volume=20" },
    { speech: [{ ...speech(speaker)[0], regions: [region(0, 1)] }] },
    { speech: Array(17).fill(speech(speaker)[0]) },
  ])
    await assert.rejects(
      setup().executor.executeWithIdentity(id(100), addMusic(change), "no_run"),
      refused("invalid_input"),
      JSON.stringify(change),
    );
});

test("refuses music and speech that do not fit the sources", async () => {
  for (const [change, code] of [
    [{ sourceEndUs: "6000001" }, "invalid_input"],
    [{ sourceStartUs: "6000000" }, "invalid_commands"],
    [{ endUs: "20000001" }, "invalid_commands"],
    [{ sourceEndUs: "1040000" }, "invalid_commands"],
    [{ attackUs: "1" }, "invalid_commands"],
    [{ speech: speech(speaker, speaker) }, "invalid_input"],
    [{ speech: speech(id(77)) }, "invalid_input"],
  ] as const)
    await assert.rejects(
      setup().executor.executeWithIdentity(id(100), addMusic(change), "no_run"),
      refused(code),
      JSON.stringify(change),
    );
  await assert.rejects(
    setup({ durationUs: "9000000" }).executor.executeWithIdentity(id(100), addMusic(), "no_run"),
    refused("invalid_subject"),
  );
});

test("every named asset is authorized, and once more before the command is accepted", async () => {
  for (const asset of [song, speaker]) {
    const s = setup();
    s.denied.add(asset);
    await assert.rejects(
      s.executor.executeWithIdentity(id(100), addMusic(), "no_run"),
      refused("denied"),
    );
    const late: ReturnType<typeof setup> = setup({ onRead: () => late.denied.add(asset) });
    await assert.rejects(
      late.executor.executeWithIdentity(id(100), addMusic(), "no_run"),
      refused("denied"),
    );
  }
});

type Row = Record<string, unknown>;
const stored = (row: Row | undefined, seen?: (sql: string, values: unknown[]) => void) =>
  new PostgresAudioEvidence({
    query: async (sql: string, values: unknown[]) => {
      seen?.(sql, values);
      return { rows: row ? [row] : [] };
    },
  } as unknown as Pick<Pool, "query">);
test("stored speech counts only for the exact, wholly analyzed source", async () => {
  const load = () =>
    JSON.parse(
      readFileSync(
        path.join(__dirname, "../../schemas/fixtures/media-analysis/us202.json"),
        "utf8",
      ),
    );
  const read = (change: (d: ReturnType<typeof load>) => void, options: { hash?: string } = {}) => {
    const document = load(),
      speech = document.sections.audio.data.speech.source;
    speech.scopeStartUs = "0";
    speech.scopeEndUs = document.source.durationUs;
    change(document);
    return stored({ ...recordedAnalysis(document), duration: "120000000" }).speech(
      ids.project,
      document.mediaAssetId,
      "a".repeat(64),
      options.hash ?? contentHash(document),
      new AbortController().signal,
    );
  };
  assert.deepEqual(await read(() => undefined), {
    durationUs: "120000000",
    regions: [region(31000000, 32000000)],
  });
  for (const change of [
    (d) => (d.sections.audio.data.speech.source.scopeEndUs = "90000000"),
    (d) => (d.sections.audio.data.speech.source.scopeStartUs = "1"),
    (d) => delete d.sections.audio.data.speech,
    (d) => (d.sections.audio = { status: "missing" }),
    (d) => (d.source.durationUs = "110000000"),
    (d) => (d.extra = true),
  ] as ((d: ReturnType<typeof load>) => void)[])
    await assert.rejects(read(change), refused("invalid_subject"));
  await assert.rejects(
    read(() => undefined, { hash: "c".repeat(64) }),
    refused("invalid_subject"),
  );
});
test("music has to be a validated asset with sound in this project", async () => {
  const signal = new AbortController().signal;
  let query = "";
  const found = stored({ kind: "video", duration: "6000000" }, (sql, values) => {
    query = sql;
    assert.deepEqual(values, [ids.project, song]);
  });
  assert.deepEqual(await found.music(ids.project, song, signal), {
    kind: "video",
    durationUs: "6000000",
  });
  for (const condition of [
    "project_id=$1",
    "validation_status='validated'",
    "audio_codec IS NOT NULL",
  ])
    assert.ok(query.includes(condition), condition);
  await assert.rejects(
    stored(undefined).music(ids.project, song, signal),
    refused("invalid_subject"),
  );
  await assert.rejects(found.music(ids.project, "../song", signal), ToolError);
});
