/** US-409: one style over a long edit. The context builder, the run guard, the executor and the tools
 * are the real ones. The planner is a script that wants another style in every section: it shows
 * what the memory and the warnings do with drift, not that a model follows them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Clip,
  DEFAULT_CAPTION_STYLE,
  Timeline,
  Track,
  applyCommand,
  captionLook,
  frameRate,
  type CaptionStyleV1,
  type CreativeMemoryV1,
} from "@editagent/domain";
import {
  MEMORY_TOOL,
  RunToolGuard,
  ToolError,
  ToolExecutor,
  ToolRegistry,
  assertReviewedToolSurface,
  contentHash,
  registerCaptionTools,
  registerMemoryTool,
  registerZoomTool,
  type ExecutionRecord,
  type MemoryDeviation,
  type ToolAuditRepository,
  type ToolAuthority,
  type ToolExecution,
} from "@editagent/tool-sdk";
import { buildAgentContext, type ContextSnapshot } from "./context.js";
import { StyleMemory } from "./fixtures/style-memory.test.js";
import { packagedPrompts } from "./prompts.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const [owner, project, timelineId, track] = [1, 2, 3, 4].map(id) as [
  string,
  string,
  string,
  string,
];
const SECTION_US = 4_000_000n;
const sections = [0, 1, 2].map((n) => ({ asset: id(10 + n), clip: id(20 + n), run: id(30 + n) }));
const original = () =>
  new Timeline(timelineId, project, "0", {
    composition: {
      width: 1080,
      height: 1920,
      frameRate: frameRate(25n, 1n),
      durationUs: SECTION_US * 3n,
    },
    sources: sections.map((s) => ({ id: s.asset, kind: "video", durationUs: String(SECTION_US) })),
    tracks: [
      new Track(
        track,
        timelineId,
        "video",
        sections.map(
          (s, n) =>
            new Clip(s.clip, track, "0", String(SECTION_US), {
              sourceId: s.asset,
              timelineStartUs: String(SECTION_US * BigInt(n)),
            }),
        ),
      ),
    ],
  });
const vertical: CaptionStyleV1 = { ...DEFAULT_CAPTION_STYLE, preset: "vertical", fontSize: 36 };
/** What the script wants in each section when nothing tells it otherwise. */
const drift = [
  { intensity: 1.2, style: vertical },
  { intensity: 1.5, style: { ...vertical, highlight: "#00ff00", fontSize: 40 } },
  { intensity: 2, style: { ...vertical, color: "#fefefe", outlinePx: 2 } },
];
const tools = [
  { name: "editing.add-caption", version: "1.0.0" },
  { name: "editing.add-zoom", version: "1.0.0" },
  MEMORY_TOOL,
];

/** An edit of one project. Each section is a run of its own, with its own context, grant and
 * executor. Without a store the composition is that of a build without the memory. */
function edit(store: StyleMemory | null) {
  let timeline = original(),
    sequence = 1000;
  const warnings: MemoryDeviation[][] = [],
    seen: (CreativeMemoryV1 | null)[] = [];
  const authority: ToolAuthority = {
    async authorize(call) {
      const { kind, id: resource } = call.resource;
      if (
        call.callerId !== owner ||
        call.projectId !== project ||
        (kind === "timeline" && resource !== timelineId) ||
        (kind === "asset" && !sections.some((s) => s.asset === resource))
      )
        throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const section = async (
    n: number,
    /** The user asks for this in the request of the run. */
    request?: { zoomIntensity: number },
  ) => {
    const { asset, clip, run } = sections[n]!,
      wanted = drift[n]!,
      snapshot = timeline.toSnapshot();
    if (store) store.timelineSha256 = () => contentHash(timeline.toSnapshot());
    const registry = new ToolRegistry();
    registerCaptionTools(registry, authority, {
      read: async () => ({
        version: "1.2.0",
        durationUs: String(SECTION_US),
        words: ["Test", "one", "price"].map((text, i) => ({
          text,
          startUs: String(400_000 + i * 700_000),
          endUs: String(1_000_000 + i * 700_000),
          confidence: 0.9,
        })),
      }),
    });
    registerZoomTool(registry, authority, {
      read: async () => {
        throw new ToolError("invalid_subject");
      },
    });
    registerMemoryTool(registry, store ?? new StyleMemory());
    assertReviewedToolSurface(registry);
    const records = new Map<string, ExecutionRecord>();
    const audit = {
      begin: async (record: ExecutionRecord) => void records.set(record.id, record),
      reserve: async () => undefined,
      markStarted: async () => undefined,
      finish: async (key: string, outcome: ExecutionRecord["outcome"], code: string | null) => ({
        ...records.get(key)!,
        outcome,
        code,
      }),
      recoverAdmissions: async () => [],
    } as unknown as ToolAuditRepository;
    const guard = new RunToolGuard(
      {
        runId: run,
        callerId: owner,
        projectId: project,
        timelineId,
        creativity: "balanced",
        permissions: ["media.read", "project.write", "memory.write"],
        tools,
        assetIds: sections.map((s) => s.asset),
      },
      registry,
      authority,
      new ToolExecutor(registry, authority, audit, undefined, 4, undefined, store ?? undefined),
    );
    const observed: ContextSnapshot = {
      runId: run,
      projectId: project,
      timeline: snapshot,
      sourceSha256: contentHash(snapshot),
      analyses: sections.map((s) => ({
        assetId: s.asset,
        sourceSha256: "a".repeat(64),
        document: null,
      })),
      tools: tools.map((t) => registry.lookup(t.name, t.version).manifest),
      fonts: [],
      memory: (await store?.read(project)) ?? null,
    };
    const context = await buildAgentContext(
      { withSnapshot: async (_request, read) => read(observed) },
      packagedPrompts(),
      {
        actorId: owner,
        projectId: project,
        runId: run,
        expectedSourceSha256: observed.sourceSha256,
        prompt: { id: "agent-context", version: "1.0.0" },
        creator: { request: "Caption and zoom", preferences: "", creativity: "balanced" },
        budget: { contextWindow: 65536, responseMargin: 4096, toolMargin: 4096 },
      },
    );
    assert.ok(context.ok, JSON.stringify(context));
    const remembered = (
      JSON.parse(context.serialized) as {
        untrustedData: { creativeMemory: CreativeMemoryV1 | null };
      }
    ).untrustedData.creativeMemory;
    seen.push(remembered);
    const call = (tool: { name: string; version: string }, input: unknown) =>
      guard.executeWithIdentity(id(++sequence), {
        ...tool,
        callerId: owner,
        projectId: project,
        resource: { kind: "timeline", id: timelineId },
        input,
      });
    const commit = ({ commands }: ToolExecution) => {
      for (const command of commands) timeline = applyCommand(timeline, command).timeline;
    };
    if (request) await call(MEMORY_TOOL, { basis: "user_request", fonts: [], ...request });
    /** The script proposes what it wants. A warning makes it drop the proposal and take the
     * remembered values, which it reads from the warning. */
    const propose = async (
      tool: { name: string; version: string },
      input: Record<string, unknown>,
      corrected: (values: Map<string, string | number>) => Record<string, unknown>,
    ) => {
      const first = await call(tool, input);
      if (!first.warnings.length) return commit(first);
      warnings.push([...first.warnings]);
      const second = await call(
        tool,
        corrected(new Map(first.warnings.map((w) => [w.field, w.remembered]))),
      );
      assert.deepEqual(second.warnings, []);
      commit(second);
    };
    const zoom = {
      clipId: clip,
      startUs: "0",
      endUs: "3000000",
      easeInUs: "400000",
      easeOutUs: "400000",
      easing: "ease-in-out",
      intensity: request?.zoomIntensity ?? wanted.intensity,
      subjects: [],
    };
    await propose(tools[1]!, zoom, (values) => ({
      ...zoom,
      intensity: values.get("zoomIntensity"),
    }));
    const caption = {
      assetId: asset,
      sourceSha256: "a".repeat(64),
      analysisSha256: "b".repeat(64),
      style: wanted.style,
    };
    await propose(tools[0]!, caption, (values) => ({
      ...caption,
      style: {
        ...caption.style,
        ...Object.fromEntries(
          [...values].map(([field, value]) => [field.replace("captionStyle.", ""), value]),
        ),
      },
    }));
    if (store && !remembered)
      await call(MEMORY_TOOL, {
        basis: "agent_decision",
        fonts: [],
        zoomIntensity: wanted.intensity,
        captionStyle: captionLook(wanted.style),
      });
  };
  /** The style that the timeline really has, section by section. */
  const styles = () => {
    const snapshot = timeline.toSnapshot();
    return sections.map((s) => {
      const clip = snapshot.tracks[0]!.clips.find((c) => c.id === s.clip)!,
        captions = snapshot.captionsV1!.filter((c) => c.assetId === s.asset);
      assert.equal(captions.length, 1);
      const zooms = clip.effects.filter((e) => e.kind === "zoom");
      assert.equal(zooms.length, 1);
      return {
        zoom: (zooms[0]!.value as { intensity: number }).intensity,
        caption: captionLook(captions[0]!.style),
      };
    });
  };
  return { section, styles, warnings, seen, timeline: () => timeline };
}

test("US-409 AC1: caption style and zoom intensity are identical in every section of a long edit", async () => {
  const store = new StyleMemory(),
    w = edit(store);
  for (const n of [0, 1, 2]) await w.section(n);
  const [first, second, third] = w.styles();
  assert.deepEqual(first, { zoom: 1.2, caption: captionLook(vertical) });
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
  // The script did drift, and each difference reached it as a warning before anything was applied.
  assert.deepEqual(
    w.warnings.map((list) => list.map((d) => d.field)),
    [
      ["zoomIntensity"],
      ["captionStyle.highlight", "captionStyle.fontSize"],
      ["zoomIntensity"],
      ["captionStyle.color", "captionStyle.outlinePx"],
    ],
  );
  assert.equal(store.rows.length, 1);
});

test("US-409 AC1: without the memory the same script drifts", async () => {
  const w = edit(null);
  for (const n of [0, 1, 2]) await w.section(n);
  const styles = w.styles();
  assert.deepEqual(
    styles.map((s) => s.zoom),
    drift.map((d) => d.intensity),
  );
  assert.equal(new Set(styles.map((s) => contentHash(s.caption))).size, 3);
  assert.deepEqual(w.warnings, []);
});

test("US-409 AC2: a later run in another process reads the memory of the project", async () => {
  const rows = new StyleMemory().rows,
    first = edit(new StyleMemory(rows));
  await first.section(0);
  const written = rows[0]!;
  // The revision that a decision was made for is the state with the zoom and the captions.
  assert.equal(written.timelineSha256, contentHash(first.timeline().toSnapshot()));
  assert.equal(written.timelineId, timelineId);
  const stored = JSON.parse(JSON.stringify(rows)) as typeof rows,
    later = edit(new StyleMemory(stored));
  for (const n of [0, 1, 2]) await later.section(n);
  assert.deepEqual(later.seen[0], {
    revision: 1,
    timelineSha256: written.timelineSha256,
    schemaVersion: "1.0.0",
    captionStyle: captionLook(vertical),
    zoomIntensity: 1.2,
  });
  assert.deepEqual(
    later.styles().map((s) => s.zoom),
    [1.2, 1.2, 1.2],
  );
});

test("US-409 AC4: a request of the user overrides the memory, updates it and holds from then on", async () => {
  const store = new StyleMemory(),
    w = edit(store);
  await w.section(0);
  await w.section(1, { zoomIntensity: 1.8 });
  await w.section(2);
  const styles = w.styles();
  assert.deepEqual(
    styles.map((s) => s.zoom),
    [1.2, 1.8, 1.8],
  );
  // What the user did not mention stays as it was.
  assert.equal(new Set(styles.map((s) => contentHash(s.caption))).size, 1);
  assert.deepEqual(
    store.rows.map((r) => [r.revision, r.origin]),
    [
      [1, "agent_decision"],
      [2, "user_request"],
    ],
  );
});
