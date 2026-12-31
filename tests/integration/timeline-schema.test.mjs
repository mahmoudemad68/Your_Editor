import test from "node:test";
const { structuredClone } = globalThis;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  Timeline,
  Track,
  Clip,
  Project,
  projectId,
  userId,
  createUuidV7,
  frameRate,
  serializeProject,
  deserializeProject,
  AddTimedCaption,
  ReframeTimeline,
  AddMusic,
  SetAudioMix,
  planMusicClips,
  SetFontRole,
  planReframe,
  AddComponent,
  AddBroll,
  AddTransition,
  placeBroll,
  AddZoom,
  planZoom,
  proposeRangeRemoval,
  parseSubjectTrack,
  CommandBus,
  replay,
  DEFAULT_CAPTION_STYLE,
  segmentCaptionWords,
  applyCommand,
  parseCommand,
} from "../../packages/domain/dist/index.js";
const require = createRequire(new URL("../../packages/job-queue/package.json", import.meta.url));
const Ajv = require("ajv/dist/2020.js");
const schema = JSON.parse(
  readFileSync(new URL("../../packages/schemas/src/project.schema.json", import.meta.url), "utf8"),
);
const validate = new Ajv({ strict: true, allErrors: true, strictRequired: false }).compile(schema);
const id = (n) => createUuidV7(1700000000000 + n, new Uint8Array(10).fill(n));
/** A timed caption on the source id(4) of eight seconds. */
function captionCommand(t) {
  const words = [
      { text: "Hello", startUs: "1000000", endUs: "1500000", confidence: null },
      { text: "مَرْحَبًا", startUs: "1600000", endUs: "2500000", confidence: 0.8 },
    ],
    rules = { maxCharacters: 32, maxLines: 2, maxCharactersPerSecond: 24, minDurationUs: "500000" };
  return AddTimedCaption(id(7), t.id, {
    caption: {
      schemaVersion: "1.0.0",
      id: id(8),
      createdBy: id(2),
      assetId: id(4),
      sourceSha256: "a".repeat(64),
      sourceDurationUs: "8000000",
      evidence: { kind: "human-timed", version: "1.0.0", documentSha256: "b".repeat(64) },
      style: DEFAULT_CAPTION_STYLE,
      rules,
      blocks: segmentCaptionWords(words, "8000000", rules),
    },
  });
}
/** A slide of half a second over the join of two clips. */
function transitionCommand(commandId, timelineId, fromClipId, toClipId) {
  return AddTransition(commandId, timelineId, {
    transition: {
      id: id(90),
      fromClipId,
      toClipId,
      kind: "component",
      durationUs: "500000",
      component: { name: "slide", version: "1.0.0", props: { direction: "left" } },
      sound: "crossfade",
    },
  });
}
test("caption project/command/history versions validate separately and retain legacy rejection", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}`, import.meta.url), "utf8"),
    );
  const project11 = load("project-v1_1.schema.json"),
    command2 = load("edit-command-v2.schema.json"),
    oldCommands = load("edit-command.schema.json"),
    history11 = load("edit-history-v1_1.schema.json");
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false })
    .addSchema(schema)
    .addSchema(project11)
    .addSchema(oldCommands)
    .addSchema(command2);
  const validProject = ajv.getSchema(project11.$id),
    validCommand = ajv.getSchema(command2.$id),
    validHistory = ajv.compile(history11);
  const project = Project.create(projectId(id(1)), "Caption project", userId(id(2)), 0n);
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [new Clip(id(6), id(5), 0n, 8000000n, { sourceId: id(4) })]),
    ],
  });
  const command = captionCommand(t);
  assert.equal(validCommand(command), true, JSON.stringify(validCommand.errors));
  assert.equal(ajv.getSchema(oldCommands.$id)(command), false);
  const bus = new CommandBus(t);
  bus.apply(command);
  const json = JSON.parse(serializeProject(project, bus.timeline));
  assert.equal(json.schemaVersion, "1.1.0");
  assert.equal(validProject(json), true, JSON.stringify(validProject.errors));
  assert.equal(validate(json), false);
  assert.deepEqual(deserializeProject(json).timeline.toSnapshot(), bus.timeline.toSnapshot());
  assert.equal(
    validHistory(JSON.parse(bus.serializeHistory())),
    true,
    JSON.stringify(validHistory.errors),
  );
  assert.equal(validHistory(bus.commandLog()), true, JSON.stringify(validHistory.errors));
  assert.equal(
    validHistory(applyCommand(t, command).inverse),
    true,
    JSON.stringify(validHistory.errors),
  );
  for (const mutate of [
    (c) => (c.payload.caption.style.css = "url(https://example.com)"),
    (c) => (c.schemaVersion = 1),
    (c) => (c.payload.caption.blocks[0].lines[0][0].startUs = "-1"),
  ]) {
    const c = structuredClone(command);
    mutate(c);
    assert.equal(validCommand(c), false);
    assert.throws(() => parseCommand(c));
  }
});
test("US-310 reframe documents validate as 1.3.0 and are rejected by every older schema", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}`, import.meta.url), "utf8"),
    );
  const [
    project11,
    project13,
    path,
    command1,
    command2,
    command3,
    command4,
    history11,
    history12,
    history13,
    subject,
  ] = [
    "project-v1_1",
    "project-v1_3",
    "reframe-v1",
    "edit-command",
    "edit-command-v2",
    "edit-command-v3",
    "edit-command-v4",
    "edit-history-v1_1",
    "edit-history-v1_2",
    "edit-history-v1_3",
    "subject-track-v1",
  ].map((name) => load(`${name}.schema.json`));
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema([
    schema,
    project11,
    project13,
    path,
    command1,
    command2,
    command3,
    command4,
    history11,
    history12,
    history13,
    subject,
  ]);
  const accepts = (s, value) => ajv.validate(s.$id, value),
    valid = (s, value) => assert.equal(accepts(s, value), true, ajv.errorsText());
  const track = {
    schemaVersion: "1.0.0",
    assetId: id(4),
    sourceSha256: "a".repeat(64),
    sourceDurationUs: "8000000",
    width: 1920,
    height: 1080,
    producer: { name: "synthetic", version: "1.0.0" },
    segments: [
      {
        startUs: "0",
        endUs: "4000000",
        observations: [
          { atUs: "0", x: 100, y: 100, width: 200, height: 200, confidence: 0.9 },
          { atUs: "4000000", x: 1500.5, y: 100, width: 200, height: 200, confidence: 0.9 },
        ],
      },
    ],
  };
  valid(subject, track);
  const project = Project.create(projectId(id(1)), "Reframe project", userId(id(2)), 0n);
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [new Clip(id(6), id(5), 0n, 8000000n, { sourceId: id(4) })]),
    ],
  });
  const reframe = planReframe({
    track: parseSubjectTrack(track),
    inPoint: 0n,
    outPoint: 8000000n,
    aspect: "9:16",
    frameRate: frameRate(25n, 1n),
    noSubject: "blur",
  });
  assert.deepEqual(
    reframe.segments.map((s) => s.layout),
    ["track", "blur"],
  );
  valid(path, reframe);
  const command = ReframeTimeline(id(7), t.id, {
    aspect: "9:16",
    clips: [{ clipId: id(6), effectId: id(8), reframe }],
  });
  valid(command4, command);
  assert.equal(accepts(command1, command), false);
  assert.equal(accepts(command2, command), false);
  const bus = new CommandBus(t);
  bus.apply(command);
  const json = JSON.parse(serializeProject(project, bus.timeline));
  valid(project13, json);
  for (const [older, schemaVersion] of [
    [schema, 1],
    [project11, "1.1.0"],
  ])
    assert.equal(accepts(older, { ...json, schemaVersion }), false);
  // A timeline without a path has exactly one representation, the older one.
  const plain = JSON.parse(serializeProject(project, t));
  valid(schema, plain);
  assert.equal(accepts(project13, { ...plain, schemaVersion: "1.3.0" }), false);
  for (const document of [
    JSON.parse(bus.serializeHistory()),
    bus.commandLog(),
    applyCommand(t, command).inverse,
  ]) {
    valid(history13, document);
    assert.equal(accepts(history11, { ...document, schemaVersion: "1.1.0" }), false);
  }
  // Captions first: the history goes from 1.1.0 to 1.3.0 in one step, and undo goes back.
  const mixed = new CommandBus(t);
  mixed.apply(captionCommand(t));
  const captioned = mixed.timeline;
  assert.equal(mixed.commandLog().schemaVersion, "1.1.0");
  mixed.apply(
    ReframeTimeline(id(9), t.id, {
      aspect: "16:9",
      clips: [
        {
          clipId: id(6),
          effectId: id(10),
          reframe: planReframe({
            track: null,
            inPoint: 0n,
            outPoint: 8000000n,
            aspect: "16:9",
            frameRate: frameRate(25n, 1n),
            noSubject: "blur",
          }),
        },
      ],
    }),
  );
  valid(project13, JSON.parse(serializeProject(project, mixed.timeline)));
  const history = JSON.parse(mixed.serializeHistory());
  assert.equal(history.schemaVersion, "1.3.0");
  assert.deepEqual(
    history.entries.map((e) => [e.command.schemaVersion, e.inverse.schemaVersion]),
    [
      [2, "1.1.0"],
      [4, "1.3.0"],
    ],
  );
  valid(history13, history);
  valid(history13, mixed.commandLog());
  assert.deepEqual(CommandBus.restoreHistory(history).timeline, mixed.timeline);
  // 1.2.0 cannot hold a crop path, whether or not the build knows it.
  assert.throws(() => CommandBus.restoreHistory({ ...history, schemaVersion: "1.2.0" }));
  // A range removal (command 3) joins the same 1.3.0 history, which only its schema accepts.
  const cut = CommandBus.restoreHistory(history);
  let next = 20;
  cut.apply(
    proposeRangeRemoval(cut.timeline, {
      commandId: id(11),
      clipId: id(6),
      ranges: [{ startUs: 2000000n, endUs: 3000000n, source: "filler" }],
      words: null,
      paddingUs: 0n,
      minimumClipUs: 200000n,
      identify: () => id(next++),
    }),
  );
  for (const document of [JSON.parse(cut.serializeHistory()), cut.commandLog()]) {
    assert.equal(document.schemaVersion, "1.3.0");
    valid(history13, document);
    assert.equal(accepts(history12, { ...document, schemaVersion: "1.2.0" }), false);
  }
  assert.deepEqual(mixed.undo(), captioned);
  assert.equal(JSON.parse(serializeProject(project, mixed.timeline)).schemaVersion, "1.1.0");
  for (const mutate of [
    (c) => (c.schemaVersion = 3),
    (c) => (c.payload.clips[0].reframe.segments[0].keyframes = []),
    (c) => (c.payload.clips[0].reframe.segments[1].keyframes = [{ atUs: "5000000", x: 0, y: 0 }]),
    (c) => (c.payload.clips[0].reframe.segments[0].keyframes[0].x = -1),
    (c) => (c.payload.clips[0].reframe.url = "https://example.com"),
    (c) => (c.payload.clips = []),
  ]) {
    const c = structuredClone(command);
    mutate(c);
    assert.equal(accepts(command4, c), false);
    assert.throws(() => parseCommand(c));
  }
  for (const mutate of [
    (d) => (d.segments[0].observations[0].width = 0),
    (d) => (d.segments[0].observations[0].confidence = 2),
    (d) => (d.segments[0].observations = []),
    (d) => (d.sourceSha256 += "\n"),
    (d) => (d.width = 1920.5),
  ]) {
    const d = structuredClone(track);
    mutate(d);
    assert.equal(accepts(subject, d), false);
    assert.throws(() => parseSubjectTrack(d));
  }
});
test("US-407 font role documents validate as 1.5.0 and are rejected by every older schema", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(
        new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url),
        "utf8",
      ),
    );
  const names = [
    "project-v1_1",
    "project-v1_3",
    "project-v1_4",
    "project-v1_5",
    "reframe-v1",
    "audio-mix-v1",
    "edit-command",
    "edit-command-v2",
    "edit-command-v3",
    "edit-command-v4",
    "edit-command-v5",
    "edit-command-v6",
    "edit-history-v1_1",
    "edit-history-v1_2",
    "edit-history-v1_3",
    "edit-history-v1_4",
    "edit-history-v1_5",
  ];
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema([
    schema,
    ...names.map(load),
  ]);
  const accepts = (name, value) => ajv.validate(load(name).$id, value),
    valid = (name, value) => assert.equal(accepts(name, value), true, ajv.errorsText());
  const project = Project.create(projectId(id(1)), "Font project", userId(id(2)), 0n);
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [new Clip(id(6), id(5), 0n, 8000000n, { sourceId: id(4) })]),
    ],
  });
  const command = SetFontRole(id(9), t.id, { role: "captions", fontId: id(20) });
  valid("edit-command-v6", command);
  for (const older of ["", "-v2", "-v3", "-v4", "-v5"])
    assert.equal(accepts(`edit-command${older}`, command), false);
  // Captions first: the history goes from 1.1.0 to 1.5.0, and undo goes back.
  const bus = new CommandBus(t);
  bus.apply(captionCommand(t));
  bus.apply(command);
  bus.apply(SetFontRole(id(10), t.id, { role: "titles", fontId: "noto-sans-arabic" }));
  const json = JSON.parse(serializeProject(project, bus.timeline));
  assert.equal(json.schemaVersion, "1.5.0");
  valid("project-v1_5", json);
  for (const [older, schemaVersion] of [
    ["project", 1],
    ["project-v1_1", "1.1.0"],
    ["project-v1_3", "1.3.0"],
    ["project-v1_4", "1.4.0"],
  ])
    assert.equal(accepts(older, { ...json, schemaVersion }), false);
  const plain = JSON.parse(serializeProject(project, t));
  assert.equal(accepts("project-v1_5", { ...plain, schemaVersion: "1.5.0" }), false);
  for (const document of [
    JSON.parse(bus.serializeHistory()),
    bus.commandLog(),
    applyCommand(t, command).inverse,
  ]) {
    valid("edit-history-v1_5", document);
    for (const [older, schemaVersion] of [
      ["edit-history-v1_3", "1.3.0"],
      ["edit-history-v1_4", "1.4.0"],
    ])
      assert.equal(accepts(older, { ...document, schemaVersion }), false);
  }
  bus.undo();
  bus.undo();
  assert.equal(JSON.parse(serializeProject(project, bus.timeline)).schemaVersion, "1.1.0");
  for (const mutate of [
    (c) => (c.schemaVersion = 4),
    (c) => (c.payload.role = "body"),
    (c) => (c.payload.fontId = "/usr/share/fonts/evil.ttf"),
    (c) => (c.payload.fontId = "https://example.com/font.woff2"),
    (c) => (c.payload.fontId += "\n"),
    (c) => (c.payload.family = "Cairo"),
    (c) => delete c.payload.fontId,
  ]) {
    const c = structuredClone(command);
    mutate(c);
    assert.equal(accepts("edit-command-v6", c), false);
    assert.throws(() => parseCommand(c));
  }
  for (const fontRolesV1 of [{}, { body: "cairo" }, { captions: "Cairo" }])
    assert.equal(
      accepts("project-v1_5", { ...json, timeline: { ...json.timeline, fontRolesV1 } }),
      false,
    );
});
test("US-311 zoom documents validate as 1.6.0 and are rejected by every older schema", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url)),
    );
  const olderCommands = ["", "-v2", "-v3", "-v4", "-v5", "-v6"].map((v) => `edit-command${v}`);
  const names = [
    ...["1", "3", "4", "5", "6"].map((v) => `project-v1_${v}`),
    ...["1", "2", "3", "4", "5", "6"].map((v) => `edit-history-v1_${v}`),
    ...[...olderCommands, "edit-command-v7", "reframe-v1", "zoom-v1", "audio-mix-v1"],
  ];
  const schemas = Object.fromEntries(names.map((name) => [name, load(name)]));
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema([
    schema,
    ...Object.values(schemas),
  ]);
  const accepts = (name, value) => ajv.validate(schemas[name].$id, value),
    valid = (name, value) => assert.equal(accepts(name, value), true, ajv.errorsText()),
    json = (timeline) => JSON.parse(serializeProject(project, timeline));
  const project = Project.create(projectId(id(1)), "Zoom project", userId(id(2)), 0n);
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [new Clip(id(6), id(5), 0n, 8000000n, { sourceId: id(4) })]),
    ],
  });
  const plan = (startUs, reframe = null) =>
    planZoom({
      startUs: String(startUs),
      endUs: String(startUs + 1000000),
      easeInUs: "300000",
      easeOutUs: "0",
      easing: "ease-out",
      intensity: 1.25,
      track: null,
      reframe,
      composition: t.composition,
      point: { x: 0.9, y: 0.1 },
    });
  const zoom = (n, clipId, startUs, reframe) =>
    AddZoom(id(n), t.id, { clipId, effectId: id(n + 1), zoom: plan(startUs, reframe) });
  const command = zoom(7, id(6), 1000000);
  valid("zoom-v1", command.payload.zoom);
  valid("edit-command-v7", command);
  for (const older of olderCommands) assert.equal(accepts(older, command), false);
  const bus = new CommandBus(t);
  bus.apply(command);
  valid("project-v1_6", json(bus.timeline));
  assert.equal(json(bus.timeline).schemaVersion, "1.6.0");
  for (const v of ["1", "3", "4", "5"])
    assert.equal(
      accepts(`project-v1_${v}`, { ...json(bus.timeline), schemaVersion: `1.${v}.0` }),
      false,
    );
  assert.equal(validate({ ...json(bus.timeline), schemaVersion: 1 }), false);
  // A timeline without a zoom has exactly one representation, the older one.
  assert.equal(accepts("project-v1_6", { ...json(t), schemaVersion: "1.6.0" }), false);
  for (const document of [
    JSON.parse(bus.serializeHistory()),
    bus.commandLog(),
    applyCommand(t, command).inverse,
  ]) {
    valid("edit-history-v1_6", document);
    for (const version of ["1", "2", "3", "4", "5"])
      assert.equal(
        accepts(`edit-history-v1_${version}`, { ...document, schemaVersion: `1.${version}.0` }),
        false,
      );
  }

  // Every earlier command that may come before a zoom joins the same history, and undo goes back.
  const mixed = new CommandBus(t),
    reframe = planReframe({
      track: null,
      inPoint: 0n,
      outPoint: 8000000n,
      aspect: "16:9",
      frameRate: frameRate(25n, 1n),
      noSubject: "blur",
    });
  let next = 40;
  mixed.apply(captionCommand(t));
  mixed.apply(
    ReframeTimeline(id(20), t.id, {
      aspect: "16:9",
      clips: [{ clipId: id(6), effectId: id(21), reframe }],
    }),
  );
  mixed.apply(
    proposeRangeRemoval(mixed.timeline, {
      commandId: id(22),
      clipId: id(6),
      ranges: [{ startUs: 6000000n, endUs: 7000000n, source: "filler" }],
      words: null,
      paddingUs: 0n,
      minimumClipUs: 200000n,
      identify: () => id(next++),
    }),
  );
  const before = mixed.timeline;
  mixed.apply(zoom(24, before.tracks[0].clips[0].id, 3000000, reframe));
  valid("project-v1_6", json(mixed.timeline));
  const history = JSON.parse(mixed.serializeHistory());
  assert.equal(history.schemaVersion, "1.6.0");
  assert.deepEqual(
    history.entries.map((e) => e.command.schemaVersion),
    [2, 4, 3, 7],
  );
  valid("edit-history-v1_6", history);
  valid("edit-history-v1_6", mixed.commandLog());
  assert.deepEqual(CommandBus.restoreHistory(history).timeline, mixed.timeline);
  assert.throws(() => CommandBus.restoreHistory({ ...history, schemaVersion: "1.3.0" }));
  assert.deepEqual(mixed.undo(), before);
  assert.equal(json(mixed.timeline).schemaVersion, "1.3.0");

  for (const mutate of [
    (c) => (c.schemaVersion = 6),
    (c) => (c.payload.zoom.easing = "bounce"),
    (c) => (c.payload.zoom.intensity = 3.5),
    (c) => (c.payload.zoom.startUs = 1000000),
    (c) => (c.payload.zoom.window.size = 0),
    (c) => (c.payload.zoom.window.x = 0.5),
    (c) => (c.payload.zoom.css = "scale(9)"),
    (c) => delete c.payload.zoom.window,
  ]) {
    const c = structuredClone(command);
    mutate(c);
    assert.equal(accepts("edit-command-v7", c), false);
    assert.throws(() => parseCommand(c));
  }
});
/** A component from 0 to 1 s on a new track. */
function componentCommand(fresh, timeline, change = {}) {
  return AddComponent(fresh(), timeline, {
    component: {
      id: fresh(),
      name: "title",
      version: "1.0.0",
      props: { text: "مرحبا", size: 40.5, bold: true, rows: [{ label: "a" }] },
    },
    clipId: fresh(),
    trackId: fresh(),
    startUs: "0",
    endUs: "1000000",
    ...change,
  });
}
test("US-401 component documents validate as 1.7.0 and are rejected by every older schema", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url)),
    );
  const olderCommands = ["", "-v2", "-v3", "-v4", "-v5", "-v6", "-v7"].map(
    (v) => `edit-command${v}`,
  );
  const names = [
    ...["1", "3", "4", "5", "6", "7"].map((v) => `project-v1_${v}`),
    ...["1", "2", "3", "4", "5", "6", "7"].map((v) => `edit-history-v1_${v}`),
    ...[...olderCommands, "edit-command-v8", "component-instance-v1"],
    ...["reframe-v1", "zoom-v1", "audio-mix-v1"],
  ];
  const schemas = Object.fromEntries(names.map((name) => [name, load(name)]));
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema([
    schema,
    ...Object.values(schemas),
  ]);
  const accepts = (name, value) => ajv.validate(schemas[name].$id, value),
    valid = (name, value) => assert.equal(accepts(name, value), true, ajv.errorsText());
  const project = Project.create(projectId(id(1)), "Component project", userId(id(2)), 0n),
    json = (timeline) => JSON.parse(serializeProject(project, timeline));
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
  });
  let n = 50;
  const command = componentCommand(() => id(n++), t.id);
  valid("component-instance-v1", command.payload.component);
  valid("edit-command-v8", command);
  for (const older of olderCommands) assert.equal(accepts(older, command), false);
  const bus = new CommandBus(t);
  bus.apply(command);
  const document = json(bus.timeline);
  assert.equal(document.schemaVersion, "1.7.0");
  valid("project-v1_7", document);
  assert.deepEqual(deserializeProject(JSON.stringify(document)).timeline, bus.timeline);
  for (const v of ["1", "3", "4", "5", "6"])
    assert.equal(accepts(`project-v1_${v}`, { ...document, schemaVersion: `1.${v}.0` }), false);
  assert.equal(validate({ ...document, schemaVersion: 1 }), false);
  // A timeline without a component has exactly one representation, the older one.
  assert.equal(accepts("project-v1_7", { ...json(t), schemaVersion: "1.7.0" }), false);
  for (const value of [
    JSON.parse(bus.serializeHistory()),
    bus.commandLog(),
    applyCommand(t, command).inverse,
  ]) {
    valid("edit-history-v1_7", value);
    for (const version of ["1", "2", "3", "4", "5", "6"])
      assert.equal(
        accepts(`edit-history-v1_${version}`, { ...value, schemaVersion: `1.${version}.0` }),
        false,
      );
  }
  assert.deepEqual(bus.undo(), t);

  for (const mutate of [
    (c) => (c.schemaVersion = 7),
    (c) => (c.payload.startUs = 0),
    (c) => (c.payload.component.name = "../title"),
    (c) => (c.payload.component.name = "https://example.com/title.js"),
    (c) => (c.payload.component.version = "latest"),
    (c) => (c.payload.component.source = "external"),
    (c) => (c.payload.component.props = [1]),
    (c) => (c.payload.component.props.text = null),
    (c) => (c.payload.component.props.text = "a".repeat(1001)),
    (c) => (c.payload.component.props["on-load"] = "a"),
    (c) => delete c.payload.component.props,
  ]) {
    const c = structuredClone(command);
    mutate(c);
    assert.equal(accepts("edit-command-v8", c), false, mutate.toString());
    assert.throws(() => parseCommand(c), mutate.toString());
  }
});
test("US-403 transition documents validate as 1.9.0, alone and with everything else, and are rejected by every older schema", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url)),
    );
  const olderCommands = ["", "-v2", "-v3", "-v4", "-v5", "-v6", "-v7", "-v8", "-v9"].map(
      (v) => `edit-command${v}`,
    ),
    projects = ["1", "3", "4", "5", "6", "7", "8"],
    histories = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const schemas = Object.fromEntries(
    [
      "project",
      ...[...projects, "9"].map((v) => `project-v1_${v}`),
      ...[...histories, "9"].map((v) => `edit-history-v1_${v}`),
      ...[...olderCommands, "edit-command-v10", "component-instance-v1"],
      ...["reframe-v1", "zoom-v1", "audio-mix-v1"],
    ].map((name) => [name, load(name)]),
  );
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema(
    Object.values(schemas),
  );
  const accepts = (name, value) => ajv.validate(schemas[name].$id, value),
    valid = (name, value) => assert.equal(accepts(name, value), true, ajv.errorsText()),
    json = (timeline) => JSON.parse(serializeProject(project, timeline));
  const project = Project.create(projectId(id(1)), "Transition project", userId(id(2)), 0n);
  const clip = (n, inPoint, timelineStartUs) =>
    new Clip(id(n), id(5), inPoint, inPoint + 2000000n, { sourceId: id(4), timelineStartUs });
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1080, height: 1920, frameRate: frameRate(25n, 1n), durationUs: 6000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [
        clip(6, 0n, 0n),
        clip(7, 3000000n, 2000000n),
        clip(8, 6000000n, 4000000n),
      ]),
    ],
  });
  const command = transitionCommand(id(10), t.id, id(6), id(7));
  valid("edit-command-v10", command);
  for (const older of olderCommands) assert.equal(accepts(older, command), false, older);
  const bus = new CommandBus(t);
  bus.apply(command);
  const document = json(bus.timeline);
  assert.equal(document.schemaVersion, "1.9.0");
  assert.deepEqual(document.timeline.tracks[0].transitions, [command.payload.transition]);
  valid("project-v1_9", document);
  assert.deepEqual(deserializeProject(document).timeline, bus.timeline);
  assert.equal(accepts("project", { ...document, schemaVersion: 1 }), false);
  for (const v of projects)
    assert.equal(accepts(`project-v1_${v}`, { ...document, schemaVersion: `1.${v}.0` }), false, v);
  // A timeline with only an older transition has exactly one representation, the older one.
  const older = json(t);
  older.timeline.tracks[0].transitions = [
    { id: id(11), fromClipId: id(7), toClipId: id(8), kind: "dissolve", durationUs: "500000" },
  ];
  assert.equal(older.schemaVersion, 1);
  valid("project", older);
  assert.equal(accepts("project-v1_9", { ...older, schemaVersion: "1.9.0" }), false);
  // An older document loads, takes a transition, and keeps the one that it has.
  const later = new CommandBus(deserializeProject(older).timeline);
  later.apply(command);
  valid("project-v1_9", json(later.timeline));
  assert.deepEqual(
    json(later.timeline)
      .timeline.tracks[0].transitions.map((each) => each.kind)
      .sort(),
    ["component", "dissolve"],
  );
  for (const each of [
    JSON.parse(bus.serializeHistory()),
    JSON.parse(later.serializeHistory()),
    later.commandLog(),
    applyCommand(t, command).inverse,
  ]) {
    assert.equal(each.schemaVersion, "1.9.0");
    valid("edit-history-v1_9", each);
    for (const v of histories)
      assert.equal(
        accepts(`edit-history-v1_${v}`, { ...each, schemaVersion: `1.${v}.0` }),
        false,
        v,
      );
  }
  later.undo();
  assert.deepEqual(json(later.timeline), older);
  for (const mutate of [
    (p) => (p.extra = 1),
    (p) => delete p.sound,
    (p) => delete p.component,
    (p) => (p.sound = "silence"),
    (p) => (p.kind = "dissolve"),
    (p) => (p.durationUs = "0"),
    (p) => (p.durationUs = 500000),
    (p) => (p.fromClipId = p.fromClipId.toUpperCase()),
    (p) => (p.component.id = id(12)),
    (p) => (p.component.name = "../slide"),
    (p) => (p.component.name = "slide\n"),
    (p) => (p.component.version = "latest"),
    (p) => (p.component.version = "1.0.0\n"),
    (p) => (p.component.props = [1]),
    (p) => (p.component.props.onLoad = null),
    (p) => (p.component.props["bad name"] = 1),
  ]) {
    const changed = structuredClone(command);
    mutate(changed.payload.transition);
    assert.equal(accepts("edit-command-v10", changed), false, mutate.toString());
    assert.throws(() => parseCommand(changed), mutate.toString());
    const stored = structuredClone(document);
    mutate(stored.timeline.tracks[0].transitions[0]);
    assert.equal(accepts("project-v1_9", stored), false, mutate.toString());
    assert.throws(() => deserializeProject(stored), mutate.toString());
  }
});
test("US-413 B-roll documents validate as 1.8.0, with and without a component, and are rejected by every older schema", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url)),
    );
  const olderCommands = ["", "-v2", "-v3", "-v4", "-v5", "-v6", "-v7", "-v8"].map(
    (v) => `edit-command${v}`,
  );
  const names = [
    ...["1", "3", "4", "5", "6", "7", "8"].map((v) => `project-v1_${v}`),
    ...["1", "2", "3", "4", "5", "6", "7", "8"].map((v) => `edit-history-v1_${v}`),
    ...[...olderCommands, "edit-command-v9", "component-instance-v1"],
    ...["reframe-v1", "zoom-v1", "audio-mix-v1"],
  ];
  const schemas = Object.fromEntries(names.map((name) => [name, load(name)]));
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema([
    schema,
    ...Object.values(schemas),
  ]);
  const accepts = (name, value) => ajv.validate(schemas[name].$id, value),
    valid = (name, value) => assert.equal(accepts(name, value), true, ajv.errorsText()),
    json = (timeline) => JSON.parse(serializeProject(project, timeline));
  const project = Project.create(projectId(id(1)), "B-roll project", userId(id(2)), 0n);
  const rate = frameRate(25n, 1n);
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1080, height: 1920, frameRate: rate, durationUs: 20000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "20000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [
        new Clip(id(6), id(5), 0n, 20000000n, { sourceId: id(4) }),
      ]),
    ],
  });
  // One video and one still picture, as the placement gives them.
  const moments = [
    { startUs: 5000000n, endUs: 7000000n, query: "one" },
    { startUs: 11000000n, endUs: 13000000n, query: "two" },
  ];
  const footage = { width: 720, height: 1280, byteSize: 1000n };
  const placed = placeBroll(
    moments,
    [
      [{ ...footage, assetId: id(30), kind: "video", durationUs: 4000000n }],
      [{ ...footage, assetId: id(31), kind: "image", durationUs: null }],
    ],
    "full",
    {
      ...t.composition,
      identify: (n, part) => id(40 + n * 3 + ["clip", "reframe", "zoom"].indexOf(part)),
    },
    1000000n,
  );
  assert.equal(placed.length, 2);
  const command = AddBroll(id(7), t.id, {
    broll: { schemaVersion: "1.0.0", trackId: id(8), hookEndUs: "3000000" },
    sources: placed.map(({ footage: f }) => ({
      id: f.assetId,
      kind: f.kind,
      durationUs: "4000000",
    })),
    clips: placed.map((p) => p.clip),
  });
  valid("edit-command-v9", command);
  for (const older of olderCommands) assert.equal(accepts(older, command), false);
  const bus = new CommandBus(t);
  bus.apply(command);
  valid("project-v1_8", json(bus.timeline));
  assert.equal(json(bus.timeline).schemaVersion, "1.8.0");
  for (const v of ["1", "3", "4", "5", "6", "7"])
    assert.equal(
      accepts(`project-v1_${v}`, { ...json(bus.timeline), schemaVersion: `1.${v}.0` }),
      false,
    );
  // A timeline without B-roll has exactly one representation, the older one.
  assert.equal(accepts("project-v1_8", { ...json(t), schemaVersion: "1.8.0" }), false);
  const zoomed = AddZoom(id(50), t.id, {
    clipId: id(6),
    effectId: id(51),
    zoom: planZoom({
      startUs: "1000000",
      endUs: "2000000",
      easeInUs: "300000",
      easeOutUs: "0",
      easing: "ease-out",
      intensity: 1.25,
      track: null,
      reframe: null,
      composition: t.composition,
      point: null,
    }),
  });
  const mixed = new CommandBus(t);
  mixed.apply(zoomed);
  mixed.apply(command);
  // A component is a 1.7.0 document. With B-roll the same component is in a 1.8.0 one.
  let n = 60;
  const both = new CommandBus(t);
  both.apply(componentCommand(() => id(n++), t.id));
  const component = json(both.timeline);
  assert.equal(component.schemaVersion, "1.7.0");
  assert.equal(accepts("project-v1_8", { ...component, schemaVersion: "1.8.0" }), false);
  both.apply(command);
  valid("project-v1_8", json(both.timeline));
  assert.deepEqual(json(both.timeline).timeline.componentsV1, component.timeline.componentsV1);
  assert.deepEqual(deserializeProject(json(both.timeline)).timeline, both.timeline);
  valid("project-v1_8", json(mixed.timeline));
  for (const document of [
    JSON.parse(bus.serializeHistory()),
    JSON.parse(mixed.serializeHistory()),
    JSON.parse(both.serializeHistory()),
    both.commandLog(),
    bus.commandLog(),
    applyCommand(t, command).inverse,
  ]) {
    assert.equal(document.schemaVersion, "1.8.0");
    valid("edit-history-v1_8", document);
    for (const version of ["1", "2", "3", "4", "5", "6", "7"])
      assert.equal(
        accepts(`edit-history-v1_${version}`, { ...document, schemaVersion: `1.${version}.0` }),
        false,
      );
  }
  assert.deepEqual(
    CommandBus.restoreHistory(JSON.parse(mixed.serializeHistory())).timeline,
    mixed.timeline,
  );
  mixed.undo();
  assert.equal(json(mixed.timeline).schemaVersion, "1.6.0");
  // A history that starts from a stored 1.7.0 timeline, and the way back to it.
  const later = new CommandBus(deserializeProject(component).timeline);
  later.apply(command);
  valid("edit-history-v1_8", JSON.parse(later.serializeHistory()));
  const reopened = CommandBus.restoreHistory(later.serializeHistory());
  reopened.undo();
  assert.deepEqual(json(reopened.timeline), component);
  for (const hookEndUs of ["2999999", "0", "03000000", "3000000\n", 3000000]) {
    const c = structuredClone(command);
    c.payload.broll.hookEndUs = hookEndUs;
    assert.equal(accepts("edit-command-v9", c), false);
    assert.throws(() => parseCommand(c));
  }
  for (const mutate of [
    (c) => (c.schemaVersion = 8),
    (c) => (c.payload.sources[0].kind = "audio"),
    (c) => (c.payload.sources[0].url = "https://example.com/clip.mp4"),
    (c) => (c.payload.clips = []),
    (c) => (c.payload.clips[0].volumeDb = 0),
    (c) => delete c.payload.clips[0].zoom,
  ]) {
    const c = structuredClone(command);
    mutate(c);
    assert.equal(accepts("edit-command-v9", c), false);
    assert.throws(() => parseCommand(c));
  }
});
function document(kind = "video") {
  const p = Project.create(projectId(id(1)), "Project", userId(id(2)), 0n);
  const options = {
    kind,
    sourceId: kind === "caption" || kind === "graphics" ? null : id(4),
    text: kind === "caption" ? "مرحباً" : null,
    componentId: kind === "graphics" ? id(9) : null,
  };
  const t = new Timeline(id(3), p.id, 0n, {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: frameRate(30000n, 1001n),
      durationUs: 2000n,
    },
    sources: [{ id: id(4), kind: "video", durationUs: 10000n }],
    tracks: [new Track(id(5), id(3), kind, [new Clip(id(6), id(5), 0n, 1000n, options)])],
  });
  return JSON.parse(serializeProject(p, t));
}
test("US-314 mix documents validate as 1.4.0 and are rejected by every older schema", () => {
  const names = [
    "project",
    "project-v1_1",
    "project-v1_3",
    "project-v1_4",
    "project-v1_5",
    "reframe-v1",
    "audio-mix-v1",
    "edit-command",
    "edit-command-v2",
    "edit-command-v3",
    "edit-command-v4",
    "edit-command-v5",
    "edit-command-v6",
    "edit-history-v1_1",
    "edit-history-v1_2",
    "edit-history-v1_3",
    "edit-history-v1_4",
    "edit-history-v1_5",
  ];
  const schemas = Object.fromEntries(
    names.map((name) => [
      name,
      JSON.parse(
        readFileSync(
          new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url),
          "utf8",
        ),
      ),
    ]),
  );
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema(
    Object.values(schemas),
  );
  const accepts = (name, value) => ajv.validate(schemas[name].$id, value),
    valid = (name, value) => assert.equal(accepts(name, value), true, ajv.errorsText());
  const project = Project.create(projectId(id(1)), "Mixed project", userId(id(2)), 0n);
  const t = new Timeline(id(3), project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      new Track(id(5), id(3), "video", [new Clip(id(6), id(5), 0n, 8000000n, { sourceId: id(4) })]),
    ],
  });
  const mix = {
    schemaVersion: "1.0.0",
    voiceGainDb: 0,
    music: {
      trackId: id(9),
      gainDb: -6.5,
      fadeInUs: "0",
      fadeOutUs: "1000000",
      ducking: {
        separationDb: 18,
        attackUs: "100000",
        releaseUs: "400000",
        speech: [
          {
            assetId: id(4),
            sourceSha256: "a".repeat(64),
            documentSha256: "b".repeat(64),
            regions: [{ startUs: "0", endUs: "2000000" }],
          },
        ],
      },
    },
  };
  valid("audio-mix-v1", mix);
  const add = AddMusic(id(11), t.id, {
      source: { id: id(10), kind: "audio", durationUs: "3000000" },
      clips: planMusicClips({
        sourceStartUs: 0n,
        sourceEndUs: 3000000n,
        startUs: 0n,
        endUs: 8000000n,
        loop: true,
        frameRate: frameRate(25n, 1n),
        identify: (n) => id(20 + n),
      }),
      mix,
    }),
    set = SetAudioMix(id(12), t.id, { mix: { ...mix, voiceGainDb: 3 } });
  const bus = new CommandBus(t);
  bus.apply(captionCommand(t));
  for (const command of [add, set]) {
    valid("edit-command-v5", command);
    for (const older of ["", "-v2", "-v3", "-v4"])
      assert.equal(accepts(`edit-command${older}`, command), false);
    bus.apply(command);
  }
  const json = JSON.parse(serializeProject(project, bus.timeline)),
    history = JSON.parse(bus.serializeHistory());
  assert.deepEqual([json.schemaVersion, history.schemaVersion], ["1.4.0", "1.4.0"]);
  valid("project-v1_4", json);
  valid("edit-history-v1_4", history);
  for (const [name, schemaVersion] of [
    ["project", 1],
    ["project-v1_1", "1.1.0"],
    ["project-v1_3", "1.3.0"],
  ]) {
    assert.equal(accepts(name, json), false);
    assert.equal(accepts(name, { ...json, schemaVersion }), false);
  }
  for (const schemaVersion of ["1.1.0", "1.2.0", "1.3.0"])
    assert.equal(
      accepts(`edit-history-v${schemaVersion.slice(0, 3).replace(".", "_")}`, {
        ...history,
        schemaVersion,
      }),
      false,
    );
  assert.deepEqual(
    deserializeProject(JSON.stringify(json)).timeline.toSnapshot(),
    bus.timeline.toSnapshot(),
  );
  // The schema and the domain refuse the same unsafe or out-of-range settings.
  for (const change of [
    (m) => (m.filter = "volume=20"),
    (m) => (m.voiceGainDb = 12.5),
    (m) => (m.music.ducking.separationDb = 11),
    (m) => (m.music.fadeInUs = "01"),
    (m) => (m.music.ducking.speech = []),
    (m) => delete m.music.ducking.releaseUs,
  ]) {
    const bad = structuredClone(set);
    change(bad.payload.mix);
    assert.equal(accepts("edit-command-v5", bad), false);
    assert.throws(() => parseCommand(bad));
  }
  // US-407: with font roles the same mix is a 1.5.0 document, in either order of the commands.
  const font = SetFontRole(id(13), t.id, { role: "captions", fontId: id(40) });
  for (const [commands, inverses] of [
    [
      [add, font, set],
      ["1.4.0", "1.5.0", "1.5.0"],
    ],
    [
      [font, add, set],
      ["1.5.0", "1.5.0", "1.5.0"],
    ],
  ]) {
    const both = new CommandBus(t);
    for (const command of commands) both.apply(command);
    const document = JSON.parse(serializeProject(project, both.timeline)),
      stored = JSON.parse(both.serializeHistory());
    assert.deepEqual([document.schemaVersion, stored.schemaVersion], ["1.5.0", "1.5.0"]);
    assert.deepEqual(document.timeline.audioMixV1, set.payload.mix);
    assert.deepEqual(document.timeline.fontRolesV1, { captions: id(40) });
    valid("project-v1_5", document);
    assert.equal(accepts("project-v1_4", { ...document, schemaVersion: "1.4.0" }), false);
    assert.deepEqual(
      stored.entries.map((e) => e.inverse.schemaVersion),
      inverses,
    );
    for (const value of [stored, both.commandLog(), stored.entries.at(-1).inverse]) {
      valid("edit-history-v1_5", value);
      assert.equal(accepts("edit-history-v1_4", { ...value, schemaVersion: "1.4.0" }), false);
    }
    assert.deepEqual(CommandBus.restoreHistory(stored).timeline, both.timeline);
    // The mix keeps its own bounds inside the newer document.
    document.timeline.audioMixV1.music.ducking.separationDb = 11;
    assert.equal(accepts("project-v1_5", document), false);
    // A history that starts from a stored mix: the baseline is a 1.4.0 timeline.
    const later = new CommandBus(bus.timeline);
    later.apply(font);
    valid("edit-history-v1_5", JSON.parse(later.serializeHistory()));
  }
});
test("US-311 with US-314, US-401, US-403, US-407 and US-413: every order of five edits validates with a cut, a component, B-roll and a transition, with undo", () => {
  const load = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../packages/schemas/src/${name}.schema.json`, import.meta.url)),
    );
  const ajv = new Ajv({ strict: true, allErrors: true, strictRequired: false }).addSchema(
    [
      ...["", "-v1_1", "-v1_3", "-v1_4", "-v1_5", "-v1_6", "-v1_7", "-v1_8", "-v1_9"].map(
        (v) => `project${v}`,
      ),
      ...["", "-v2", "-v3", "-v4", "-v5", "-v6", "-v7", "-v8", "-v9", "-v10"].map(
        (v) => `edit-command${v}`,
      ),
      ...["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((v) => `edit-history-v1_${v}`),
      ...["reframe-v1", "zoom-v1", "audio-mix-v1", "component-instance-v1"],
    ].map(load),
  );
  const accepts = (kind, d, version = d.schemaVersion) =>
    ajv.validate(
      `https://editagent.local/schemas/${kind}${version === 1 ? "" : `-v${version.slice(0, 3).replace(".", "_")}`}.schema.json`,
      { ...d, schemaVersion: version },
    );
  const valid = (kind, d) => assert.equal(accepts(kind, d), true, ajv.errorsText());
  const project = Project.create(projectId(id(1)), "All edits", userId(id(2)), 0n),
    rate = frameRate(25n, 1n),
    T = id(3);
  const empty = new Timeline(T, project.id, 0n, {
    composition: { width: 1920, height: 1080, frameRate: rate, durationUs: 8000000n },
    sources: [{ id: id(4), kind: "video", durationUs: "8000000" }],
    tracks: [
      // One source over two clips that touch, so that the join can take a transition.
      new Track(id(5), T, "video", [
        new Clip(id(6), id(5), 0n, 5000000n, { sourceId: id(4) }),
        new Clip(id(9), id(5), 5000000n, 8000000n, { sourceId: id(4), timelineStartUs: 5000000n }),
      ]),
    ],
  });
  const pictures = (t) => t.tracks.find((track) => track.kind === "video").clips;
  // Reframing covers every picture, B-roll included.
  const shown = (t) =>
    t.tracks
      .filter((track) => /^(video|overlay)$/.test(track.kind))
      .flatMap((track) => track.clips);
  // The clip that holds a source time, because a cut can come first.
  const at = (t, us) => pictures(t).find((c) => c.inPoint <= us && c.outPoint > us);
  let next;
  const fresh = () => id(next++);
  /** Each edit with the oldest document version that can hold its result. */
  const edits = {
    caption: ["1.1.0", (t) => captionCommand(t)],
    cut: [
      1,
      (t) =>
        proposeRangeRemoval(t, {
          commandId: fresh(),
          clipId: at(t, 6000000n).id,
          ranges: [{ startUs: 6000000n, endUs: 6500000n, source: "filler" }],
          words: null,
          paddingUs: 0n,
          minimumClipUs: 200000n,
          identify: fresh,
        }),
    ],
    reframe: [
      "1.3.0",
      (t) =>
        ReframeTimeline(fresh(), T, {
          aspect: "16:9",
          clips: shown(t).map((clip) => ({
            clipId: clip.id,
            effectId: fresh(),
            reframe: planReframe({
              track: null,
              inPoint: clip.inPoint,
              outPoint: clip.outPoint,
              aspect: "16:9",
              frameRate: rate,
              noSubject: "blur",
            }),
          })),
        }),
    ],
    music: [
      "1.4.0",
      (t) =>
        AddMusic(fresh(), T, {
          source: { id: id(30), kind: "audio", durationUs: "3000000" },
          clips: planMusicClips({
            sourceStartUs: 0n,
            sourceEndUs: 3000000n,
            startUs: 0n,
            endUs: t.composition.durationUs,
            loop: true,
            frameRate: rate,
            identify: fresh,
          }),
          mix: {
            schemaVersion: "1.0.0",
            voiceGainDb: 0,
            music: {
              trackId: id(31),
              gainDb: -6,
              fadeInUs: "0",
              fadeOutUs: "1000000",
              ducking: {
                separationDb: 18,
                attackUs: "100000",
                releaseUs: "400000",
                speech: [
                  {
                    assetId: id(4),
                    sourceSha256: "a".repeat(64),
                    documentSha256: "b".repeat(64),
                    regions: [{ startUs: "1000000", endUs: "2500000" }],
                  },
                ],
              },
            },
          },
        }),
    ],
    font: ["1.5.0", () => SetFontRole(fresh(), T, { role: "captions", fontId: id(40) })],
    zoom: [
      "1.6.0",
      (t) => {
        const clip = at(t, 3000000n),
          reframe = clip.effects.find((e) => e.reframe)?.reframe ?? null;
        return AddZoom(fresh(), T, {
          clipId: clip.id,
          effectId: fresh(),
          zoom: planZoom({
            startUs: "3000000",
            endUs: "4000000",
            easeInUs: "300000",
            easeOutUs: "300000",
            easing: "ease-in-out",
            intensity: 1.5,
            track: null,
            reframe,
            composition: t.composition,
            point: { x: 0.4, y: 0.4 },
          }),
        });
      },
    ],
    component: ["1.7.0", () => componentCommand(fresh, T)],
    broll: [
      "1.8.0",
      () =>
        AddBroll(fresh(), T, {
          broll: { schemaVersion: "1.0.0", trackId: id(33), hookEndUs: "3000000" },
          sources: [{ id: id(32), kind: "video", durationUs: "4000000" }],
          clips: [
            {
              clipId: id(34),
              sourceId: id(32),
              inPoint: "0",
              outPoint: "2000000",
              timelineStartUs: "3500000",
              reframe: null,
              zoom: null,
            },
          ],
        }),
    ],
    transition: ["1.9.0", () => transitionCommand(fresh(), T, id(6), id(9))],
  };
  const orders = (names) =>
    names.length < 2
      ? [names]
      : names.flatMap((name, i) =>
          orders(names.filter((_, other) => other !== i)).map((rest) => [name, ...rest]),
        );
  const versions = [1, "1.1.0", "1.3.0", "1.4.0", "1.5.0", "1.6.0", "1.7.0", "1.8.0", "1.9.0"],
    newest = (list) => versions[Math.max(...list.map((v) => versions.indexOf(v)))],
    text = (timeline) => serializeProject(project, timeline);
  let checked = 0;
  const { cut, component, broll, transition, ...others } = edits;
  assert.ok(cut && component && broll && transition);
  for (const [i, uncut] of orders(Object.keys(others)).entries()) {
    // The cut, the component, the B-roll and the transition take every place in turn. All orders would take minutes.
    const order = uncut
      .toSpliced(i % 6, 0, "cut")
      .toSpliced(i % 7, 0, "component")
      .toSpliced(i % 8, 0, "broll")
      .toSpliced(i % 9, 0, "transition");
    next = 100;
    let bus = new CommandBus(empty);
    const states = [text(empty)],
      name = order.join();
    // Reframing after a zoom stays refused, whatever else the timeline holds.
    const last = order.indexOf("reframe"),
      late = order.indexOf("zoom") < last;
    for (const [n, edit] of order.entries()) {
      const command = edits[edit][1](bus.timeline);
      if (late && n === last) {
        assert.throws(() => bus.apply(command), /zoom/i, name);
        break;
      }
      bus.apply(command);
      const document = JSON.parse(text(bus.timeline)),
        version = newest(order.slice(0, n + 1).map((done) => edits[done][0]));
      states.push(text(bus.timeline));
      // Exactly one version holds the state, and reading it back changes no byte.
      assert.equal(document.schemaVersion, version, name);
      for (const other of versions)
        assert.equal(accepts("project", document, other), other === version, `${name} ${other}`);
      const read = deserializeProject(states.at(-1));
      assert.equal(serializeProject(read.project, read.timeline), states.at(-1));
    }
    if (late) {
      assert.equal(text(bus.timeline), states.at(-1), "A refused command changes nothing");
      continue;
    }
    assert.deepEqual(JSON.parse(states.at(-1)).timeline.fontRolesV1, { captions: id(40) });
    const complete = JSON.parse(bus.serializeHistory());
    assert.equal(complete.schemaVersion, "1.9.0");
    assert.deepEqual(replay(empty, bus.commandLog()).toSnapshot(), bus.timeline.toSnapshot());
    valid("edit-history", complete);
    valid("edit-history", bus.commandLog());
    assert.equal(accepts("edit-history", complete, "1.8.0"), false);
    // The history is stored and read before every step of undo and redo.
    const reopen = () => (bus = CommandBus.restoreHistory(bus.serializeHistory()));
    for (let i = order.length - 1; i >= 0; i--) {
      reopen().undo();
      assert.equal(text(bus.timeline), states[i], `${name}: undo to ${i}`);
    }
    for (let i = 1; i <= order.length; i++) {
      reopen().redo();
      assert.equal(text(bus.timeline), states[i], `${name}: redo to ${i}`);
    }
    checked++;
  }
  assert.equal(checked, 60);
});
test("project.json schema agrees with all five canonical track variants and domain round-trip", () => {
  for (const kind of ["video", "overlay", "graphics", "caption", "audio"]) {
    const d = document(kind);
    assert.equal(validate(d), true, JSON.stringify(validate.errors));
    assert.deepEqual(JSON.parse(serializeProject(...Object.values(deserializeProject(d)))), d);
  }
});
for (const mutate of [
  (d) => (d.schemaVersion = 2),
  (d) => (d.timeline.tracks[0].kind = "script"),
  (d) => (d.timeline.tracks[0].clips[0].outPoint = 1000),
  (d) => (d.timeline.tracks[0].clips[0].opacity = null),
  (d) => (d.timeline.composition.frameRate.numerator = "0"),
  (d) => (d.project.memberships[0].role = "admin"),
  (d) => (d.timeline.id = "not-a-uuid"),
  (d) => Object.defineProperty(d, "__proto__", { value: { polluted: true }, enumerable: true }),
])
  test("malformed project shape rejects in schema and pure domain", () => {
    const d = document();
    mutate(d);
    assert.equal(validate(d), false);
    assert.throws(() => deserializeProject(d));
  });
test("schema-valid but impossible references/ranges require canonical domain validation", () => {
  for (const mutate of [
    (d) => (d.timeline.tracks[0].clips[0].outPoint = "10001"),
    (d) => (d.timeline.tracks[0].clips[0].sourceId = id(99)),
    (d) => d.timeline.tracks.push(d.timeline.tracks[0]),
  ]) {
    const d = document();
    mutate(d);
    assert.equal(validate(d), true);
    assert.throws(() => deserializeProject(d));
  }
});

for (const transform of [(v) => v.toUpperCase(), (v) => v.replace(/[a-f]/, (c) => c.toUpperCase())])
  test("project schema/parser reject noncanonical identity spelling", () => {
    for (const mutate of [
      (d) => (d.project.id = transform(d.project.id)),
      (d) => (d.project.memberships[0].userId = transform(d.project.memberships[0].userId)),
      (d) => (d.timeline.id = transform(d.timeline.id)),
      (d) => (d.timeline.sources[0].id = transform(d.timeline.sources[0].id)),
      (d) => (d.timeline.tracks[0].id = transform(d.timeline.tracks[0].id)),
      (d) => (d.timeline.tracks[0].clips[0].id = transform(d.timeline.tracks[0].clips[0].id)),
    ]) {
      const d = document();
      mutate(d);
      assert.equal(validate(d), false);
      assert.throws(() => deserializeProject(d));
    }
  });
test("structural schema permits join records; authoritative Track/parser reject conflicting joins", () => {
  const d = document(),
    track = d.timeline.tracks[0];
  track.clips.push({
    ...track.clips[0],
    id: id(7),
    inPoint: "1000",
    outPoint: "2000",
    timelineStartUs: "1000",
  });
  const first = { id: id(10), fromClipId: id(6), toClipId: id(7), kind: "cut", durationUs: "0" };
  track.transitions = [first];
  assert.equal(validate(d), true);
  assert.doesNotThrow(() => deserializeProject(d));
  for (const kind of ["cut", "dissolve"]) {
    track.transitions = [
      first,
      { ...first, id: id(11), kind, durationUs: kind === "cut" ? "0" : "100" },
    ];
    assert.equal(validate(d), true); // Cross-record projected uniqueness is a domain invariant.
    assert.throws(() => deserializeProject(d), /Duplicate/);
  }
});
test("project parser rejects malformed UTF-16 while preserving valid multilingual text exactly", () => {
  for (const text of [
    "\uD800",
    "\uDC00",
    "\uD800x",
    "\uDC00\uD800",
    "hello",
    "مرحبا",
    "😀",
    "Hello مرحبا 🌍",
  ]) {
    const d = document("caption");
    d.timeline.tracks[0].clips[0].text = text;
    assert.equal(validate(d), true); // Domain adds JS UTF-16 validity, beyond structural schema.
    if (!text.isWellFormed()) assert.throws(() => deserializeProject(d), /Unicode/);
    else {
      const restored = deserializeProject(d);
      assert.equal(serializeProject(restored.project, restored.timeline), JSON.stringify(d));
    }
  }
});
