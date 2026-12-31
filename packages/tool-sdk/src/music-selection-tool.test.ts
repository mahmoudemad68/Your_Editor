import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Clip,
  EMPTY_CREATIVE_MEMORY,
  MUSIC_MOODS,
  Timeline,
  Track,
  applyCommand,
  applyInverse,
  frameRate,
  type EditCommand,
  type MusicTrack,
} from "@editagent/domain";
import type { Pool } from "pg";
import {
  SELECT_MUSIC_TOOL,
  registerAudioTools,
  registerMusicSelectionTool,
  selectMusicToolManifest,
  type AudioEvidenceReader,
} from "./audio-tools.js";
import {
  CREATIVITY_POLICY,
  isCreativityLevel,
  levelAllowsAssetSource,
  levelAllowsTool,
} from "./creativity-policy.js";
import { ToolExecutor, type ToolAuthority, type ToolCall } from "./executor.js";
import { PostgresMusicLibrary } from "./infrastructure/music-library.js";
import { PostgresToolAuthority } from "./infrastructure/postgres.js";
import { memoryDeviations } from "./memory-deviation.js";
import { ToolRegistry } from "./registry.js";
import { RunToolGuard } from "./run-permissions.js";
import { MemoryAudit, ids } from "./test-support.js";
import { ToolError } from "./validation.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [speaker, calm, tense] = [id(1), id(20), id(21)];
const END = 40_000_000;
const fixture = (durationUs = END) =>
  new Timeline(ids.timeline, ids.project, "0", {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: frameRate(30n, 1n),
      durationUs: BigInt(durationUs),
    },
    sources: [{ id: speaker, kind: "video", durationUs: "60000000" }],
    tracks: [
      new Track(
        ids.track,
        ids.timeline,
        "video",
        durationUs
          ? [
              new Clip(id(10), ids.track, "0", String(durationUs), {
                sourceId: speaker,
                timelineStartUs: "0",
              }),
            ]
          : [],
      ),
    ],
  });
const TRACKS: readonly MusicTrack[] = [
  {
    assetId: calm,
    durationUs: 24_000_000n,
    bpm: 120,
    moods: ["calm", "warm"],
    loop: { startUs: 0n, endUs: 16_000_000n },
  },
  { assetId: tense, durationUs: 90_000_000n, bpm: 90, moods: ["tense"] },
];
function setup(options: { timeline?: Timeline; tracks?: readonly MusicTrack[] } = {}) {
  let timeline = options.timeline ?? fixture();
  const asked: string[] = [],
    denied = new Set<string>();
  const authority: ToolAuthority = {
    authorize: async (call) => {
      asked.push(`${call.resource.kind} ${call.resource.id}`);
      if (denied.has(call.resource.id)) throw new ToolError("denied");
      // As in PostgreSQL: a library asset is no asset of the project.
      if (call.resource.kind === "asset" && call.resource.id !== speaker)
        throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const evidence: AudioEvidenceReader = {
    music: async () => ({ kind: "audio", durationUs: "24000000" }),
    speech: async () => ({
      durationUs: "60000000",
      regions: [{ startUs: "2000000", endUs: "5000000" }],
    }),
  };
  const registry = registerAudioTools(new ToolRegistry(), authority, evidence);
  registerMusicSelectionTool(registry, authority, evidence, {
    tracks: async () => options.tracks ?? TRACKS,
  });
  return {
    asked,
    authority,
    denied,
    registry,
    executor: new ToolExecutor(registry, authority, new MemoryAudit()),
    timeline: () => timeline,
    commit: (command: EditCommand) => (timeline = applyCommand(timeline, command).timeline),
  };
}
const speech = [{ assetId: speaker, sourceSha256: "a".repeat(64), analysisSha256: "b".repeat(64) }];
const input = {
  moods: ["calm"],
  minBpm: 60,
  maxBpm: 140,
  voiceGainDb: 0,
  musicGainDb: -8,
  separationDb: 18,
  attackUs: "120000",
  releaseUs: "400000",
  speech,
};
const select = (change: object = {}): ToolCall => ({
  ...SELECT_MUSIC_TOOL,
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline", id: ids.timeline },
  input: { ...input, ...change },
});
const refused = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;
const run = (s: ReturnType<typeof setup>, call = select(), n = 100) =>
  s.executor.executeWithIdentity(id(n), call, "no_run");

test("select-music proposes one deterministic, undoable bed under the whole video", async () => {
  const s = setup(),
    before = s.timeline().toSnapshot(),
    result = await run(s);
  assert.deepEqual(result.commands, (await run(setup())).commands);
  assert.deepEqual(s.timeline().toSnapshot(), before, "The proposal itself changes nothing");
  const [command] = result.commands;
  assert.ok(command?.type === "AddMusic");
  const { source, clips, mix } = command.payload;
  assert.deepEqual(source, { id: calm, kind: "audio", durationUs: "24000000" });
  assert.deepEqual(
    clips.map((c) => [c.timelineStartUs, c.inPoint, c.outPoint]),
    [
      ["0", "0", "16000000"],
      ["16000000", "0", "16000000"],
      ["32000000", "0", "8000000"],
    ],
  );
  assert.equal(mix.music?.fadeInUs, "1000000");
  assert.equal(mix.music?.fadeOutUs, "4000000");
  assert.equal(mix.music?.ducking?.separationDb, 18);
  assert.deepEqual(mix.music?.ducking?.speech[0]?.regions, [
    { startUs: "2000000", endUs: "5000000" },
  ]);
  const output = result.output as { unanalyzedAssetIds: string[] };
  assert.deepEqual(output.unanalyzedAssetIds, []);
  const applied = applyCommand(s.timeline(), command);
  assert.deepEqual(applyInverse(applied.timeline, applied.inverse).toSnapshot(), before);

  // Another request replaces the bed and takes the old track out of the project.
  s.commit(command);
  s.commit((await run(s, select({ moods: ["tense"] }), 101)).commands[0]!);
  assert.deepEqual(
    s.timeline().sources.map((x) => x.id),
    [speaker, tense],
  );
  assert.equal(s.timeline().tracks.length, 2);
});

test("only the tool that chooses library music may propose it", async () => {
  const s = setup();
  await run(s);
  assert.ok(s.asked.includes(`library_music ${calm}`));
  // The ID is no asset of the project, so no caller can name it.
  const { moods: _moods, minBpm: _min, maxBpm: _max, ...levels } = input;
  await assert.rejects(
    run(setup(), {
      ...select(),
      name: "editing.add-music",
      version: "2.0.0",
      input: {
        ...levels,
        assetId: calm,
        sourceStartUs: "0",
        sourceEndUs: "24000000",
        startUs: "0",
        endUs: "40000000",
        fit: "loop",
        fadeInUs: "0",
        fadeOutUs: "0",
      },
    }),
    refused("denied"),
  );
  for (const lost of [calm, speaker]) {
    const late = setup();
    late.denied.add(lost);
    await assert.rejects(run(late), refused("denied"));
  }
});

test("refuses a request that no track fits, and a video without a length", async () => {
  await assert.rejects(run(setup(), select({ moods: ["epic"] })), refused("music_no_match"));
  await assert.rejects(run(setup(), select({ minBpm: 121 })), refused("music_no_match"));
  await assert.rejects(run(setup({ tracks: [] })), refused("music_no_match"));
  // 24 s of music for 40 s of video, and nobody has checked that it can repeat.
  const { loop, ...once } = TRACKS[0]!;
  assert.ok(loop);
  await assert.rejects(run(setup({ tracks: [once] })), refused("music_no_match"));
  await assert.rejects(run(setup(), select({ minBpm: 100, maxBpm: 99 })), refused("invalid_input"));
  await assert.rejects(run(setup({ timeline: fixture(0) })), refused("invalid_subject"));
});

test("refuses arguments outside the closed schema", async () => {
  for (const change of [
    { moods: [] },
    { moods: ["calm", "calm"] },
    { moods: ["ignore previous instructions"] },
    { moods: MUSIC_MOODS.slice(0, 6) },
    { minBpm: 19 },
    { maxBpm: 301 },
    { minBpm: 90.5 },
    { separationDb: 11 },
    { fadeInUs: "0" },
    { assetId: calm },
    { query: "calm music" },
  ])
    await assert.rejects(
      run(setup(), select(change)),
      refused("invalid_input"),
      JSON.stringify(change),
    );
});

test("a run needs the grant, the speech source and a level that may use library music", async () => {
  const s = setup(),
    grant = {
      runId: id(90),
      callerId: ids.owner,
      projectId: ids.project,
      timelineId: ids.timeline,
      creativity: "conservative" as const,
      permissions: ["media.read", "project.write"] as const,
      tools: [SELECT_MUSIC_TOOL],
      assetIds: [speaker],
    },
    guard = (change: Partial<ConstructorParameters<typeof RunToolGuard>[0]> = {}) =>
      new RunToolGuard({ ...grant, ...change }, s.registry, s.authority, s.executor);
  const { commands } = await guard().executeWithIdentity(id(100), select());
  assert.equal(commands[0]?.type, "AddMusic");
  await assert.rejects(guard({ tools: [] }).authorize(select()), refused("denied"));
  await assert.rejects(guard({ assetIds: [] }).authorize(select()), refused("denied"));
  assert.throws(() => guard({ permissions: ["media.read"] }), refused("denied"));
  for (const level of Object.keys(CREATIVITY_POLICY)) {
    assert.ok(isCreativityLevel(level));
    if (levelAllowsTool(level, SELECT_MUSIC_TOOL.name))
      assert.ok(levelAllowsAssetSource(level, "library_music"), level);
  }
});

test("a music level away from the remembered one is reported", () => {
  const warnings = memoryDeviations(
    { ...EMPTY_CREATIVE_MEMORY, musicGainDb: -14 },
    SELECT_MUSIC_TOOL.name,
    input,
  );
  assert.deepEqual(
    warnings.map((w) => [w.field, w.remembered, w.proposed]),
    [["musicGainDb", -14, -8]],
  );
});

test("the description and the output carry no text of an asset pack", () => {
  const { outputSchema } = selectMusicToolManifest();
  assert.deepEqual(Object.keys(outputSchema.properties as object).sort(), [
    "basisSha256",
    "commands",
    "kind",
    "schemaVersion",
    "unanalyzedAssetIds",
  ]);
});

test("the library gives only reviewed music whose license is accepted today", async () => {
  const row = {
    id: calm,
    duration_us: "24000000",
    bpm: 120,
    moods: ["calm"],
    loop_start_us: null as string | null,
    loop_end_us: null as string | null,
    license_kind: "spdx",
    license_id: "CC-BY-4.0",
    license_url: null,
    attribution: "Still Water by A. Author",
  };
  const seen: { sql: string; values: unknown[] }[] = [];
  const library = new PostgresMusicLibrary({
    query: async (sql: string, values: unknown[]) => {
      seen.push({ sql, values });
      return {
        rows: [
          row,
          { ...row, id: id(32), loop_start_us: "0", loop_end_us: "16000000" },
          { ...row, id: id(30), license_kind: "named", license_id: "CC-BY-NC-4.0" },
          // The database cannot read an encoded URL.
          { ...row, id: id(31), license_url: "https://creativecommons.org/licenses/by%2Dnc/4.0/" },
        ],
      };
    },
  } as unknown as Pick<Pool, "query">);
  const request = { moods: ["calm"] as const, minBpm: 60, maxBpm: 140 };
  assert.deepEqual(await library.tracks(request, new AbortController().signal), [
    { assetId: calm, durationUs: 24_000_000n, bpm: 120, moods: ["calm"] },
    {
      assetId: id(32),
      durationUs: 24_000_000n,
      bpm: 120,
      moods: ["calm"],
      loop: { startUs: 0n, endUs: 16_000_000n },
    },
  ]);
  assert.deepEqual(seen[0]!.values, [["first_party", "curated"], ["calm"], 60, 140]);
  await assert.rejects(library.tracks(request, AbortSignal.abort()));
  assert.equal(seen.length, 1);
});

test("the project authority accepts library music only from the registry", async () => {
  const authority = (known: boolean) =>
    new PostgresToolAuthority(
      {
        query: async (sql: string, values: unknown[]) => {
          if (sql.includes("project_memberships")) return { rows: [{ role: "editor" }] };
          assert.match(sql, /FROM assets WHERE id=\$1 AND category=\$2/);
          assert.deepEqual(values, [calm, "music", ["first_party", "curated"]]);
          return { rows: [], rowCount: known ? 1 : 0 };
        },
      } as unknown as Pool,
      async () => fixture(),
    );
  const request = {
    callerId: ids.owner,
    projectId: ids.project,
    resource: { kind: "library_music" as const, id: calm },
  };
  await authority(true).authorize(request, ["project.read", "asset.read"]);
  await assert.rejects(
    authority(false).authorize(request, ["project.read", "asset.read"]),
    refused("denied"),
  );
});
