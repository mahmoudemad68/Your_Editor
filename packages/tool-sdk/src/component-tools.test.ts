import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AddComponent,
  AddTransition,
  Clip,
  Timeline,
  Track,
  applyCommand,
  applyInverse,
} from "@editagent/domain";
import { registerComponentTools } from "./component-tools.js";
import { ToolExecutor, type ToolAuthority, type ToolCall } from "./executor.js";
import { ToolRegistry } from "./registry.js";
import { MemoryAudit, componentCatalog, ids } from "./test-support.js";
import { ToolError } from "./validation.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
function setup(
  width = 1920,
  height = 1080,
  { frameRate = { numerator: 30n, denominator: 1n }, catalog = componentCatalog } = {},
) {
  let timeline = new Timeline(ids.timeline, ids.project, "0", {
    composition: {
      width,
      height,
      frameRate,
      durationUs: 5000000n,
    },
  });
  const authority: ToolAuthority = {
    authorize: async ({ callerId, projectId }) => {
      if (callerId !== ids.owner || projectId !== ids.project) throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const registry = registerComponentTools(new ToolRegistry(), authority, catalog),
    audit = new MemoryAudit(),
    executor = new ToolExecutor(registry, authority, audit);
  return {
    registry,
    audit,
    executor,
    current: () => timeline,
    /** Runs one call and saves its command, like the host of the tools. */
    async add(n: number, change: object = {}) {
      const { commands } = await executor.executeWithIdentity(id(n), add(change), "no_run");
      const applied = applyCommand(timeline, commands[0]);
      const before = timeline;
      timeline = applied.timeline;
      return { command: commands[0]!, before, inverse: applied.inverse };
    },
  };
}
const add = (change: object = {}): ToolCall => ({
  name: "editing.add-component",
  version: "1.0.0",
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline", id: ids.timeline },
  input: {
    category: "text",
    name: "note",
    version: "1.0.0",
    startUs: "1000000",
    endUs: "2000000",
    props: { text: "مرحبا" },
    ...change,
  },
});
const list = (...categories: string[]): ToolCall => ({
  ...add(),
  name: "components.list-components",
  resource: { kind: "project", id: ids.project },
  input: { categories },
});
const refused = (code: string, message?: RegExp) => (error: unknown) =>
  error instanceof ToolError && error.code === code && (!message || message.test(error.message));

test("lists the components of the categories with everything that a call needs", async () => {
  const s = setup();
  const names = async (n: number, ...categories: string[]) => {
    const { output } = await s.executor.executeWithIdentity(id(n), list(...categories), "no_run");
    return (output as { components: { name: string }[] }).components;
  };
  assert.deepEqual(
    (await names(100, "text", "title")).map((c) => c.name),
    ["card", "note"],
  );
  assert.deepEqual(await names(101, "progress"), []);
  const [note] = componentCatalog.list().filter((c) => c.name === "note");
  assert.deepEqual(await names(102, "text"), [
    {
      name: "note",
      version: "1.0.0",
      description: note!.description,
      category: "text",
      propsSchema: note!.propsSchema,
      exampleProps: note!.preview.props,
      duration: note!.duration,
      aspectRatios: note!.aspectRatios,
      tags: note!.tags,
    },
  ]);
  for (const [n, categories] of [[], ["other"], ["text", "text"]].entries())
    await assert.rejects(names(110 + n, ...categories), refused("invalid_input"));
});

test("proposes one undoable instance on a new track above the video", async () => {
  const s = setup(),
    { command, before, inverse } = await s.add(100);
  assert.equal(command.type, "AddComponent");
  const { componentsV1, tracks } = s.current().toSnapshot();
  assert.deepEqual(
    componentsV1!.map(({ name, version, props }) => ({ name, version, props })),
    [{ name: "note", version: "1.0.0", props: { text: "مرحبا" } }],
  );
  const clip = tracks.at(-1)!.clips[0]!;
  assert.deepEqual(
    [tracks.at(-1)!.kind, clip.componentId, clip.timelineStartUs, clip.outPoint],
    ["graphics", componentsV1![0]!.id, "1000000", "1000000"],
  );
  assert.deepEqual(applyInverse(s.current(), inverse).toSnapshot(), before.toSnapshot());
});

test("instances share a track until they overlap", async () => {
  const s = setup();
  await s.add(100);
  await s.add(101, { startUs: "2000000", endUs: "3000000" });
  assert.equal(s.current().tracks.length, 1);
  await s.add(102, { startUs: "1500000", endUs: "2500000" });
  assert.equal(s.current().tracks.length, 2);
});

test("AC2: a refused input names its field, before the call is admitted", async () => {
  const s = setup();
  let n = 100;
  for (const [change, field] of [
    [{ props: { text: 7 } }, "/props/text"],
    [{ props: {} }, "/props/text"],
    [{ props: "text" }, "/props"],
    [{ name: "unknown" }, "/name"],
    [{ version: "2.0.0" }, "/version"],
    [{ category: "title" }, "/category"],
    [{ endUs: "1050000" }, "/endUs"],
    [{ endUs: "4000000" }, "/endUs"],
    [{ endUs: "1000000" }, "/endUs"],
  ] as const) {
    const executionId = id(n++);
    await assert.rejects(
      s.executor.executeWithIdentity(executionId, add(change), "no_run"),
      refused("invalid_input", new RegExp(`"field":"${field}"`)),
    );
    assert.equal((await s.audit.get(executionId))?.outcome, "rejected");
  }
  assert.equal(s.audit.started.size, 0);
});

test("a component stays in its aspect ratios and in the composition", async () => {
  const card = { category: "title", name: "card" };
  await setup(1080, 1920).add(100, card);
  await assert.rejects(setup().add(100, card), refused("component_aspect_unsupported"));
  // 4:3 is no ratio of any component.
  await assert.rejects(setup(1440, 1080).add(100), refused("component_aspect_unsupported"));
  await assert.rejects(
    setup().add(100, { startUs: "4500000", endUs: "5500000" }),
    refused("invalid_commands"),
  );
});

test("an interval has to show a frame of the composition, and a refusal names its end", async () => {
  // The built-in title may last one microsecond, so only the frame rate can refuse a duration.
  const catalog = {
    ...componentCatalog,
    list: () =>
      componentCatalog
        .list()
        .map((c) => ({ ...c, duration: { ...c.duration, minimumUs: "1", defaultUs: "1" } })),
  };
  const add = (rate: [bigint, bigint], startUs: string, endUs: string) => {
    const s = setup(1920, 1080, {
      frameRate: { numerator: rate[0], denominator: rate[1] },
      catalog,
    });
    return { s, added: s.add(100, { startUs, endUs }) };
  };
  const whole = [30n, 1n] as [bigint, bigint],
    ntsc = [30000n, 1001n] as [bigint, bigint];
  for (const [rate, startUs, endUs] of [
    [whole, "1", "2"],
    [whole, "33334", "66667"],
    [ntsc, "33368", "66733"],
    // Behind the start of the last frame, which is at 4966667.
    [whole, "4966668", "5000000"],
  ] as const) {
    const { s, added } = add(rate, startUs, endUs);
    await assert.rejects(
      added,
      refused("invalid_input", /\[\{"field":"\/endUs","rule":"visible_frame"\}\]/),
    );
    const record = await s.audit.get(id(100));
    assert.deepEqual([record?.outcome, record?.code], ["failed", "invalid_input"]);
    assert.equal(s.current().tracks.length, 0);
  }
  for (const [rate, startUs, endUs] of [
    [whole, "0", "1"],
    [whole, "33333", "33334"],
    // The same interval as above shows a frame at the other rate.
    [whole, "33368", "66733"],
    [ntsc, "33367", "33368"],
  ] as const) {
    const { s, added } = add(rate, startUs, endUs);
    await added;
    assert.equal(s.current().tracks.length, 1);
  }
});

test("the level of a run limits the categories that it lists and adds", async () => {
  const s = setup(1080, 1920);
  const run = (n: number, call: ToolCall, level: "conservative" | "balanced" | "creative") =>
    s.executor.executeWithIdentity(id(n), call, level);
  await run(100, add(), "balanced");
  await run(101, list("text"), "balanced");
  const card = add({ category: "title", name: "card" });
  await run(102, card, "creative");
  for (const [n, [call, level]] of (
    [
      [add(), "conservative"],
      [list("text"), "conservative"],
      [card, "balanced"],
      [list("text", "title"), "balanced"],
    ] as const
  ).entries())
    await assert.rejects(run(110 + n, call, level), refused("creativity_denied"));
  // The claimed category cannot lower the level that a component needs.
  await assert.rejects(
    run(120, add({ category: "text", name: "card" }), "balanced"),
    refused("invalid_input", /\/category/),
  );
});

test("a command that another tool could not have made is refused by its own schema", () => {
  const s = setup(),
    tool = s.registry.lookup("editing.add-component", "1.0.0"),
    command = AddComponent(id(100), ids.timeline, {
      component: { id: id(1), name: "elsewhere", version: "1.0.0", props: {} },
      clipId: id(2),
      trackId: id(3),
      startUs: "0",
      endUs: "1000000",
    });
  assert.throws(
    () =>
      s.registry.validate(tool, "output", {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: "a".repeat(64),
        commands: [command],
      }),
    refused("invalid_output"),
  );
});

/** Clips of these lengths, one after another. Clip n has the ID n + 10. */
function joined(
  lengths: readonly bigint[] = [2000000n, 1000000n, 2000000n],
  frameRate = { numerator: 30n, denominator: 1n },
  size = { width: 1920, height: 1080 },
) {
  let at = 0n;
  const clips = lengths.map((length, n) => {
    const timelineStartUs = at;
    at += length;
    return new Clip(id(10 + n), id(5), 0n, length, { sourceId: id(4), timelineStartUs });
  });
  const timeline = new Timeline(ids.timeline, ids.project, "0", {
    composition: { ...size, frameRate, durationUs: at },
    sources: [{ id: id(4), kind: "video", durationUs: "10000000" }],
    tracks: [new Track(id(5), ids.timeline, "video", clips)],
  });
  const authority: ToolAuthority = {
    authorize: async () => undefined,
    timeline: async () => timeline,
  };
  const registry = registerComponentTools(new ToolRegistry(), authority, componentCatalog),
    audit = new MemoryAudit(),
    executor = new ToolExecutor(registry, authority, audit);
  return { timeline, registry, audit, run: (call: ToolCall) => executor.execute(call) };
}
const transition = (change: object = {}): ToolCall => ({
  ...add(),
  name: "editing.add-transition",
  input: {
    ...{ fromClipId: id(10), toClipId: id(11), name: "wipe", version: "1.0.0" },
    ...{ durationUs: "500000", sound: "dip", props: { text: "Hello" } },
    ...change,
  },
});

test("US-403 AC2: proposes one undoable transition that records its type and its length", async () => {
  const { timeline, run } = joined(),
    { commands } = await run(transition()),
    applied = applyCommand(timeline, commands[0]);
  assert.equal(commands.length, 1);
  const [recorded] = applied.timeline.toSnapshot().tracks[0]!.transitions;
  const { id: _id, ...rest } = recorded!;
  assert.deepEqual(rest, {
    ...{ fromClipId: id(10), toClipId: id(11), kind: "component", durationUs: "500000" },
    component: { name: "wipe", version: "1.0.0", props: { text: "Hello" } },
    sound: "dip",
  });
  assert.deepEqual(
    applyInverse(applied.timeline, applied.inverse).toSnapshot(),
    timeline.toSnapshot(),
  );
});

test("US-403 AC1: a transition is refused where the two clips have no room for it", async () => {
  // The longest that the clip of one second allows, and one microsecond more.
  await joined().run(transition());
  const refusal = async (s: ReturnType<typeof joined>, change: object, expected: string) => {
    await assert.rejects(s.run(transition(change)), refused("invalid_input", new RegExp(expected)));
  };
  await refusal(joined(), { durationUs: "500001" }, '"/durationUs","rule":"clip_length"');
  // The limits of the manifest are checked before the call is admitted.
  for (const durationUs of ["99999", "2000001"]) {
    const s = joined([9000000n, 9000000n]);
    await refusal(s, { durationUs }, '"/durationUs","rule":"duration"');
    assert.equal(s.audit.started.size, 0);
  }
  await refusal(joined(), { toClipId: id(12) }, '"/toClipId","rule":"adjacent"');
  await refusal(
    joined(),
    { fromClipId: id(11), toClipId: id(10) },
    '"/toClipId","rule":"adjacent"',
  );
  await refusal(joined(), { fromClipId: id(99) }, '"/fromClipId","rule":"clip"');
  await refusal(joined(), { toClipId: id(99) }, '"/toClipId","rule":"clip"');
  // A tenth of a second between two frames of a slow composition.
  await refusal(
    joined([1500000n, 1500000n], { numerator: 1n, denominator: 1n }),
    { durationUs: "100000" },
    '"/durationUs","rule":"visible_frame"',
  );
  await assert.rejects(
    joined(undefined, undefined, { width: 1440, height: 1080 }).run(transition()),
    refused("component_aspect_unsupported"),
  );
});

test("US-403: a transition takes only a component of its category, with props that it accepts", async () => {
  for (const [change, field] of [
    [{ name: "note" }, "/name"],
    [{ version: "2.0.0" }, "/version"],
    [{ props: {} }, "/props/text"],
    [{ sound: "mute" }, "/sound"],
  ] as const) {
    const s = joined();
    await assert.rejects(
      s.run(transition(change)),
      refused("invalid_input", new RegExp(`"field":"${field}"`)),
    );
    assert.equal(s.audit.started.size, 0);
  }
  // And no transition gets a place of its own.
  for (const change of [{ name: "wipe" }, { name: "wipe", category: "transition" }])
    await assert.rejects(setup().add(100, change), refused("invalid_input"));
  // A command of another tool is refused by its own schema.
  const { registry } = joined(),
    command = AddTransition(id(100), ids.timeline, {
      transition: {
        ...{ id: id(1), fromClipId: id(10), toClipId: id(11), kind: "component" },
        durationUs: "500000",
        component: { name: "elsewhere", version: "1.0.0", props: {} },
        sound: "dip",
      },
    });
  assert.throws(
    () =>
      registry.validate(registry.lookup("editing.add-transition", "1.0.0"), "output", {
        ...{ schemaVersion: 1, kind: "timeline-proposal", basisSha256: "a".repeat(64) },
        commands: [command],
      }),
    refused("invalid_output"),
  );
});
