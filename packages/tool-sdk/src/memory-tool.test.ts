import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Clip,
  DEFAULT_CAPTION_STYLE,
  Timeline,
  Track,
  captionLook,
  creativeMemory,
  frameRate,
  type CreativeMemoryV1,
} from "@editagent/domain";
import { ToolExecutor, type ToolAuthority, type ToolCall } from "./executor.js";
import { MEMORY_TOLERANCE, memoryDeviations } from "./memory-deviation.js";
import { MEMORY_TOOL, registerMemoryTool } from "./memory-tool.js";
import { ToolRegistry } from "./registry.js";
import { MemoryAudit, MemoryStore, authority as projectAuthority, ids } from "./test-support.js";
import { registerZoomTool } from "./zoom-tool.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const clip = id(1);
const timeline = new Timeline(ids.timeline, ids.project, "0", {
  composition: { width: 1920, height: 1080, frameRate: frameRate(25n, 1n), durationUs: 8000000n },
  sources: [{ id: id(2), kind: "video", durationUs: "8000000" }],
  tracks: [
    new Track(ids.track, ids.timeline, "video", [
      new Clip(clip, ids.track, "0", "8000000", { sourceId: id(2), timelineStartUs: "0" }),
    ]),
  ],
});
const authority: ToolAuthority = {
  authorize: (call, permissions) =>
    call.resource.kind === "font"
      ? Promise.resolve()
      : projectAuthority.authorize(call, permissions),
  timeline: async () => timeline,
};
function setup(store = new MemoryStore()) {
  const registry = registerZoomTool(registerMemoryTool(new ToolRegistry(), store), authority, {
    read: async () => {
      throw new Error("not used");
    },
  });
  const audit = new MemoryAudit();
  return {
    store,
    audit,
    executor: new ToolExecutor(registry, authority, audit, undefined, 4, undefined, store),
  };
}
const base = {
  callerId: ids.owner,
  projectId: ids.project,
  resource: { kind: "timeline" as const, id: ids.timeline },
};
const remember = (input: Record<string, unknown>): ToolCall => ({
  ...base,
  ...MEMORY_TOOL,
  input: { basis: "agent_decision", fonts: [], ...input },
});
const zoom = (intensity: number): ToolCall => ({
  ...base,
  name: "editing.add-zoom",
  version: "1.0.0",
  input: {
    clipId: clip,
    startUs: "0",
    endUs: "2000000",
    easeInUs: "400000",
    easeOutUs: "400000",
    easing: "linear",
    intensity,
    subjects: [],
  },
});

test("US-409: a decision is one audited write that proposes no edit", async () => {
  const { executor, store, audit } = setup(),
    look = captionLook({ ...DEFAULT_CAPTION_STYLE, fontSize: 40 });
  const { output, commands, record } = await executor.execute(
    remember({ captionStyle: look, fonts: [{ role: "titles", fontId: "cairo" }] }),
  );
  assert.deepEqual(commands, []);
  assert.deepEqual(output, {
    schemaVersion: 1,
    kind: "creative-memory",
    revision: 1,
    changed: true,
  });
  assert.equal(store.rows[0]!.executionId, record.id);
  assert.equal(store.rows[0]!.timelineSha256, "0".repeat(64));
  assert.equal((await audit.get(record.id))!.toolName, MEMORY_TOOL.name);
  assert.deepEqual((await store.read(ids.project))!.memory, {
    schemaVersion: "1.0.0",
    captionStyle: look,
    fonts: { titles: "cairo" },
  });
});

test("US-409 AC4: the agent fills gaps, and only a request of the user replaces a value", async () => {
  const { executor, store } = setup();
  await executor.execute(remember({ zoomIntensity: 1.2 }));
  await executor.execute(remember({ musicGainDb: -18, zoomIntensity: 1.2 }));
  await assert.rejects(executor.execute(remember({ zoomIntensity: 1.3, pacing: "fast" })), {
    code: "memory_conflict",
  });
  assert.equal(store.rows.length, 2);
  const same = await executor.execute(remember({ zoomIntensity: 1.2 }));
  assert.deepEqual(same.output, {
    schemaVersion: 1,
    kind: "creative-memory",
    revision: 2,
    changed: false,
  });
  await executor.execute(remember({ basis: "user_request", zoomIntensity: 1.3 }));
  assert.equal((await store.read(ids.project))!.memory.zoomIntensity, 1.3);
  assert.deepEqual(
    store.rows.map((r) => r.origin),
    ["agent_decision", "agent_decision", "user_request"],
  );
});

test("US-409: a write without a decision, with a repeated role or unreadable captions is refused", async () => {
  const { executor, store } = setup();
  for (const input of [
    {},
    {
      fonts: [
        { role: "titles", fontId: "cairo" },
        { role: "titles", fontId: "inter" },
      ],
    },
    {
      captionStyle: captionLook({
        ...DEFAULT_CAPTION_STYLE,
        color: DEFAULT_CAPTION_STYLE.background,
      }),
    },
  ])
    await assert.rejects(executor.execute(remember(input)), { code: "invalid_input" });
  assert.equal(store.rows.length, 0);
});

test("US-409: a cancelled write leaves no memory", async () => {
  const { executor, store } = setup(),
    stop = new AbortController();
  stop.abort();
  await assert.rejects(executor.execute(remember({ zoomIntensity: 1.2 }), stop.signal), {
    code: "cancelled",
  });
  assert.equal(store.rows.length, 0);
});

test("US-409 AC4: a call outside the tolerance runs unchanged and carries a warning", async () => {
  const { executor } = setup();
  assert.deepEqual((await executor.execute(zoom(1.5))).warnings, []);
  await executor.execute(remember({ zoomIntensity: 1.2 }));
  for (const [intensity, warned] of [
    [1.2, false],
    [1.25, false],
    [1.15, false],
    [1.26, true],
    [1.14, true],
  ] as const) {
    const { commands, warnings } = await executor.execute(zoom(intensity));
    const [command] = commands;
    assert.ok(command?.type === "AddZoom");
    assert.ok(JSON.stringify(command.payload).includes(String(intensity)));
    assert.deepEqual(
      warnings,
      warned
        ? [
            {
              code: "memory_deviation",
              field: "zoomIntensity",
              remembered: 1.2,
              proposed: intensity,
              tolerance: MEMORY_TOLERANCE.zoomIntensity,
            },
          ]
        : [],
    );
  }
});

test("US-409: the memory is read only for a tool that states a style, and a failed read stops the call", async () => {
  let reads = 0;
  class Broken extends MemoryStore {
    override async read(): Promise<never> {
      reads++;
      throw new Error("connection lost");
    }
  }
  const { executor } = setup(new Broken());
  await assert.rejects(executor.execute(remember({})), { code: "invalid_input" });
  assert.equal(reads, 0);
  // Without the memory nobody could say whether the agent should have been warned.
  await assert.rejects(executor.execute(zoom(1.5)), { code: "execution_failed" });
  assert.equal(reads, 1);
});

test("US-409: every tool that states a style is compared with the memory", () => {
  const memory: CreativeMemoryV1 = creativeMemory({
    schemaVersion: "1.0.0",
    aspectRatio: "9:16",
    fonts: { titles: "cairo" },
    captionStyle: captionLook(DEFAULT_CAPTION_STYLE),
    musicGainDb: -18,
    zoomIntensity: 1.2,
    userPreferences: "fields: none",
  });
  const fields = (tool: string, input: unknown) =>
    memoryDeviations(memory, tool, input).map((d) => d.field);
  const style = { ...DEFAULT_CAPTION_STYLE, fontSize: 40, outline: "#010203" };
  for (const tool of ["editing.add-caption", "editing.update-caption-style"]) {
    assert.deepEqual(fields(tool, { style }), ["captionStyle.outline", "captionStyle.fontSize"]);
    // The frame and the language decide these, not the project.
    assert.deepEqual(
      fields(tool, {
        style: {
          ...DEFAULT_CAPTION_STYLE,
          preset: "square",
          marginPermille: 90,
          direction: "rtl",
        },
      }),
      [],
    );
  }
  for (const tool of ["editing.add-music", "editing.mix-audio"]) {
    assert.deepEqual(fields(tool, { musicGainDb: -17 }), []);
    assert.deepEqual(fields(tool, { musicGainDb: -16.9 }), ["musicGainDb"]);
  }
  assert.deepEqual(fields("editing.reframe-video", { aspectRatio: "1:1" }), ["aspectRatio"]);
  assert.deepEqual(fields("editing.set-font-role", { role: "titles", fontId: "inter" }), [
    "fonts.titles",
  ]);
  // Nothing is remembered for this role.
  assert.deepEqual(fields("editing.set-font-role", { role: "keywords", fontId: "inter" }), []);
  assert.deepEqual(fields("editing.trim-video", { clipId: clip }), []);
  // The memory knows cuts and dissolves. Every other transition differs from both.
  for (const [transitionStyle, name, warned] of [
    ["dissolve", "crossfade", false],
    ["cut", "crossfade", true],
    ["dissolve", "slide", true],
    ["cut", "slide", true],
  ] as const)
    assert.equal(
      memoryDeviations(
        creativeMemory({ schemaVersion: "1.0.0", transitionStyle }),
        "editing.add-transition",
        { name },
      ).length,
      warned ? 1 : 0,
      `${name} after ${transitionStyle}`,
    );
  assert.deepEqual(fields("editing.add-transition", { name: "slide" }), []);
});
