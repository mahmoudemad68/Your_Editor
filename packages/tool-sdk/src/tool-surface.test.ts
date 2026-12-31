import assert from "node:assert/strict";
import { test } from "node:test";
import { assetSearchToolManifest, registerAssetSearchTool } from "./asset-search-tool.js";
import {
  audioToolManifests,
  registerAudioTools,
  registerMusicSelectionTool,
  selectMusicToolManifest,
} from "./audio-tools.js";
import { brollToolManifest, registerBrollTool } from "./broll-tool.js";
import {
  addComponentToolManifest,
  addTransitionToolManifest,
  listComponentsToolManifest,
  registerComponentTools,
} from "./component-tools.js";
import { captionToolManifests, registerCaptionTools } from "./caption-tools.js";
import { editingToolManifests, registerEditingTools } from "./editing-tools.js";
import { fontRoleToolManifest, registerFontTools } from "./font-tools.js";
import { highlightToolManifest, registerHighlightTools } from "./highlight-tools.js";
import { memoryToolManifest, registerMemoryTool } from "./memory-tool.js";
import { registerReframeTool, reframeToolManifest } from "./reframe-tool.js";
import { registerZoomTool, zoomToolManifest } from "./zoom-tool.js";
import { ToolRegistry, type ToolManifest, type ToolPermission } from "./registry.js";
import { MemoryStore, authority, componentCatalog, manifest, tool } from "./test-support.js";
import {
  REVIEWED_TOOLS,
  argumentReferences,
  assertReviewedToolSurface,
  reviewToolSurface,
} from "./tool-surface.js";

const implementation = tool((i) => ({ output: i, costMicros: 0 }));
const evidence = {
  read: async () => {
    throw new Error("not used");
  },
};
const shipped = () => {
  const registry = registerEditingTools(new ToolRegistry(), authority);
  registerCaptionTools(registry, authority, evidence);
  registerHighlightTools(registry, authority, evidence);
  registerReframeTool(registry, authority, evidence);
  const audio = { music: evidence.read, speech: evidence.read };
  registerAudioTools(registry, authority, audio);
  registerMusicSelectionTool(registry, authority, audio, { tracks: evidence.read });
  registerBrollTool(
    registry,
    authority,
    { broll: evidence.read },
    { find: async () => evidence.read() },
  );
  registerFontTools(registry, authority);
  registerZoomTool(registry, authority, evidence);
  registerComponentTools(registry, authority, componentCatalog);
  registerAssetSearchTool(registry, {
    search: async () => {
      throw new Error("not used");
    },
  });
  return registerMemoryTool(registry, new MemoryStore());
};
const withTool = (m: ToolManifest) => {
  const registry = shipped();
  registry.register(m, { mode: "in-process", tool: implementation });
  return registry;
};
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

test("US-319 T2: the shipped tools are exactly the reviewed surface", () => {
  const registry = shipped();
  assert.deepEqual(reviewToolSurface(registry), []);
  assert.deepEqual(
    registry
      .discover()
      .map((m) => `${m.name}@${m.version}`)
      .sort(),
    [...REVIEWED_TOOLS.keys()].sort(),
  );
  assert.equal(
    registry.discover().length,
    editingToolManifests().length +
      captionToolManifests().length +
      audioToolManifests().length +
      [
        highlightToolManifest(),
        reframeToolManifest(),
        fontRoleToolManifest(),
        zoomToolManifest(),
        memoryToolManifest(),
        assetSearchToolManifest(),
        selectMusicToolManifest(),
        brollToolManifest(),
        listComponentsToolManifest(),
        addComponentToolManifest(componentCatalog),
        addTransitionToolManifest(componentCatalog),
      ].length,
  );
});

test("US-319 T2: adding a shell, file or network tool fails the surface review", () => {
  const text = { type: "string", minLength: 1, maxLength: 4096 };
  for (const [name, properties] of [
    ["system.shell", { command: text }],
    ["files.read", { path: text }],
    ["files.write", { path: text, content: text }],
    ["network.fetch", { url: text }],
    ["project.delete", { projectId: text }],
    // Only closed arguments: the name still has to be reviewed.
    ["system.reboot", { delay: { type: "integer", minimum: 0, maximum: 1 } }],
  ] as const) {
    const registry = withTool(manifest({ name, inputSchema: object(properties) }));
    assert.deepEqual(reviewToolSurface(registry), [`${name}@1.0.0: not a reviewed tool`]);
    assert.throws(() => assertReviewedToolSurface(registry), /not a reviewed tool/);
  }
});

test("US-319 T2: the manifest vocabulary has no shell, file, network or delete permission", () => {
  for (const permission of [
    "shell",
    "process.spawn",
    "filesystem.read",
    "filesystem.write",
    "network",
    "asset.write",
    "asset.delete",
    "project.delete",
  ])
    assert.throws(
      () =>
        new ToolRegistry().register(
          manifest({ permissions: ["project.read", permission as ToolPermission] }),
          { mode: "in-process", tool: implementation },
        ),
      /invalid_manifest|Manifest field/,
    );
});

test("US-319 T2: a reviewed tool cannot widen its arguments, permissions, effect or binding", () => {
  // Cost 0: a pending change adds a validation charge that only a remote binding may declare.
  const crop = editingToolManifests(0).find((m) => m.name === "editing.crop-video")!;
  const properties = crop.inputSchema.properties as Record<string, unknown>;
  const remote = { mode: "remote", target: "render" } as const;
  const review = (m: ToolManifest, local = false) => {
    const registry = new ToolRegistry();
    registry.register(m, local ? { mode: "in-process", tool: implementation } : remote);
    return reviewToolSurface(registry).join("; ");
  };
  assert.equal(review(crop), "");
  const path = { type: "string", maxLength: 256 };
  assert.match(
    review({ ...crop, inputSchema: object({ ...properties, outputPath: path }) }),
    /\/outputPath is an unreviewed argument/,
  );
  // Data can also travel in arguments that are not strings.
  const byte = { type: "integer", minimum: 0, maximum: 255 };
  for (const [change, expected] of [
    [{ bytes: { type: "array", maxItems: 4096, items: byte } }, "/bytes/* is an unreviewed"],
    [{ nested: object({ code: byte }) }, "/nested/code is an unreviewed"],
    [{ overwrite: { type: "boolean" } }, "/overwrite is an unreviewed"],
    [{ nothing: { type: "null" } }, "/nothing is an unreviewed"],
    [{ x: { type: "integer" } }, "/x is not a closed number"],
    [{ x: { type: "boolean" } }, "/x is not a closed number"],
  ] as const)
    assert.ok(
      review({ ...crop, inputSchema: object({ ...properties, ...change }) }).includes(expected),
      expected,
    );
  assert.match(
    review({ ...crop, inputSchema: object({ ...properties, assetId: path }) }),
    /\/assetId is not a closed asset/,
  );
  assert.match(
    review({ ...crop, inputSchema: object({ x: properties.x }) }),
    /\/assetId is missing/,
  );
  assert.match(
    review({ ...crop, permissions: [...crop.permissions, "analysis.read"] }),
    /permissions differ/,
  );
  assert.match(review(crop, true), /binding differs/);
  assert.match(review({ ...crop, version: "1.0.1" }), /not a reviewed tool/);
});

test("US-407: a font argument is only an ID, never a path, a URL or a family name", () => {
  const manifest = fontRoleToolManifest(),
    { role, fontId } = manifest.inputSchema.properties as Record<string, object>;
  const review = (font: unknown) => {
    const registry = new ToolRegistry();
    registry.register(
      { ...manifest, inputSchema: object({ role, fontId: font }) },
      { mode: "in-process", tool: implementation },
    );
    return reviewToolSurface(registry).join("; ");
  };
  assert.equal(review(fontId), "");
  for (const change of [{ maxLength: 256 }, { pattern: "^[a-z0-9-/.]+$(?![\\s\\S])" }])
    assert.match(review({ ...fontId, ...change }), /\/fontId is not a closed font/);
  assert.match(review({ type: "string", maxLength: 36 }), /\/fontId is not a closed font/);
});

test("US-409: the memory tool takes no text and cannot propose an edit", () => {
  const manifest = memoryToolManifest(),
    properties = manifest.inputSchema.properties as Record<string, object>;
  const review = (change: Partial<ToolManifest>) => {
    const registry = new ToolRegistry();
    registry.register({ ...manifest, ...change }, { mode: "in-process", tool: implementation });
    return reviewToolSurface(registry).join("; ");
  };
  assert.equal(review({}), "");
  assert.match(
    review({
      inputSchema: object({ ...properties, userPreferences: { type: "string", maxLength: 500 } }),
    }),
    /\/userPreferences is an unreviewed argument/,
  );
  assert.match(
    review({ permissions: ["project.read", "memory.write", "timeline.propose"], mutating: true }),
    /permissions differ.*effect/,
  );
});

test("US-412: the search text is short and is the only text of the tool", () => {
  const manifest = assetSearchToolManifest(),
    properties = manifest.inputSchema.properties as Record<string, object>;
  const review = (change: Record<string, object>) => {
    const registry = new ToolRegistry();
    registry.register(
      { ...manifest, inputSchema: object({ ...properties, ...change }) },
      { mode: "in-process", tool: implementation },
    );
    return reviewToolSurface(registry).join("; ");
  };
  assert.equal(review({}), "");
  assert.match(
    review({ query: { ...properties.query, maxLength: 201 } }),
    /\/query is not a closed search_text/,
  );
  assert.match(
    review({ category: { type: "string", minLength: 1, maxLength: 200 } }),
    /\/category is not a closed literal/,
  );
  assert.match(
    review({ notes: { type: "string", minLength: 1, maxLength: 200 } }),
    /\/notes is an unreviewed argument/,
  );
});

test("US-401: component props are the only open argument, and the component is a closed choice", () => {
  const manifest = addComponentToolManifest(componentCatalog),
    properties = manifest.inputSchema.properties as Record<string, object>;
  const review = (change: Record<string, object>) => {
    const registry = new ToolRegistry();
    registry.register(
      { ...manifest, inputSchema: object({ ...properties, ...change }) },
      { mode: "in-process", tool: implementation },
    );
    return reviewToolSurface(registry).join("; ");
  };
  assert.equal(review({}), "");
  assert.match(
    review({ name: { type: "string", maxLength: 40 } }),
    /\/name is not a closed literal/,
  );
  assert.match(
    review({ props: { ...properties.props, maxProperties: 64 } }),
    /\/props is not a closed component_props/,
  );
  assert.match(review({ options: properties.props! }), /\/options is an unreviewed argument/);
  // An open object cannot pass as an array item or below a closed object without its own entry.
  assert.match(
    review({ nested: object({ data: properties.props }) }),
    /\/nested\/data is an unreviewed argument/,
  );
});

test("US-403: a transition call names two clips and a closed choice, and add-component has no transition", () => {
  const { inputSchema } = addTransitionToolManifest(componentCatalog),
    names = (schema: ToolManifest["inputSchema"]) =>
      (schema.properties as { name: { enum: string[] } }).name.enum;
  assert.deepEqual(names(inputSchema), ["wipe"]);
  const component = addComponentToolManifest(componentCatalog).inputSchema;
  assert.deepEqual(names(component), ["card", "note"]);
  assert.ok(!JSON.stringify(component).includes("transition"));
  assert.deepEqual(Object.keys(inputSchema.properties as object).sort(), [
    "durationUs",
    "fromClipId",
    "name",
    "props",
    "sound",
    "toClipId",
    "version",
  ]);
});

test("US-319: a property name cannot spell the path of a reviewed argument", () => {
  const concat = editingToolManifests(0).find((m) => m.name === "editing.concat-clips")!;
  const { clips } = concat.inputSchema.properties as {
    clips: { items: ToolManifest["inputSchema"] };
  };
  const item = clips.items.properties as Record<string, unknown>;
  const review = (properties: Record<string, unknown>) => {
    const registry = new ToolRegistry();
    registry.register(
      { ...concat, inputSchema: object(properties) },
      { mode: "remote", target: "render" },
    );
    return reviewToolSurface(registry);
  };
  const problem = (path: string) =>
    `editing.concat-clips@1.0.0: ${path} has an ambiguous property name`;
  assert.deepEqual(review({ clips }), []);
  for (const [properties, path] of [
    // Each of these has the same paths and kinds as the reviewed schema.
    [{ clips, "clips/*/assetId": item.assetId }, "/clips/*/assetId"],
    [{ clips: object({ "*": clips.items }) }, "/clips/*"],
    [{ clips, "clips/*": clips.items }, "/clips/*"],
  ] as const)
    assert.deepEqual(review(properties), [problem(path)]);
  // Also below the root, and where the name holds no value.
  assert.deepEqual(review({ clips: { ...clips, items: object({ ...item, "a/b": object({}) }) } }), [
    problem("/clips/*/a/b"),
  ]);
});

test("argument references are found by reviewed path, including inside arrays", () => {
  const registry = shipped(),
    id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
  assert.deepEqual(
    argumentReferences(registry.lookup("editing.concat-clips", "1.0.0"), {
      clips: [
        { assetId: id(1), startUs: "0", endUs: "1" },
        { assetId: id(2), startUs: "0", endUs: "1" },
        { assetId: id(1), startUs: "1", endUs: "2" },
      ],
    }),
    { asset: [id(1), id(2)], clip: [], caption: [], font: [] },
  );
  assert.deepEqual(
    argumentReferences(registry.lookup("editing.set-font-role", "1.0.0"), {
      role: "captions",
      fontId: id(3),
    }),
    { asset: [], clip: [], caption: [], font: [id(3)] },
  );
  assert.throws(
    () => argumentReferences(registry.lookup("editing.concat-clips", "1.0.0"), { clips: "x" }),
    /denied/,
  );
});
