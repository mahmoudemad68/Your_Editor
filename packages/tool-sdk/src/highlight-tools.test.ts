import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AddTimedCaption,
  Clip,
  DEFAULT_CAPTION_STYLE,
  Effect,
  Timeline,
  Track,
  applyCommand,
  frameRate,
  frameTime,
  firstFrameFrom,
  segmentHighlightUnits,
  serializeCommand,
  type CaptionWordV1,
} from "@editagent/domain";
import { ToolExecutor, type ToolAuthority } from "./executor.js";
import {
  HIGHLIGHT_TOOL,
  highlightSource,
  highlightToolManifest,
  registerHighlightTools,
} from "./highlight-tools.js";
import type { CaptionEvidenceReader } from "./caption-tools.js";
import { PostgresCaptionEvidence } from "./infrastructure/caption-evidence.js";
import { ToolRegistry } from "./registry.js";
import { MAX_RUN_ARGUMENT_BYTES } from "./run-permissions.js";
import { MemoryAudit, ids } from "./test-support.js";
import { ToolError, canonicalJson, contentHash } from "./validation.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const S = 1_000_000;
/** Ten sentences of 3.1 s, 0.4 s apart. The first word of each names its topic. */
const topics = ["intro", "budget", "budget", "aside", "aside", "result", "aside", "result", "bye"];
const words: CaptionWordV1[] = topics.flatMap((topic, n) =>
  Array.from({ length: 9 }, (_, i) => ({
    text: i ? `w${i}${i === 8 ? "." : ""}` : topic,
    startUs: String(n * 3_500_000 + i * 350_000 + 13_000),
    endUs: String(n * 3_500_000 + i * 350_000 + 313_000),
    confidence: 0.9,
  })),
);
const durationUs = String(32 * S);
const clipOf = (start = "0", end = durationUs, clip = ids.caption, at = "0") =>
  new Clip(clip, ids.track, start, end, {
    sourceId: ids.tool,
    timelineStartUs: at,
    volumeDb: -3,
    effects: [new Effect(id(5), clip, "opacity", 0.5)],
  });
const timelineOf = (clips = [clipOf()], compositionUs = BigInt(durationUs)) =>
  new Timeline(ids.timeline, ids.project, "0", {
    composition: {
      width: 1920,
      height: 1080,
      frameRate: frameRate(30000n, 1001n),
      durationUs: compositionUs,
    },
    sources: [{ id: ids.tool, kind: "video", durationUs }],
    tracks: [new Track(ids.track, ids.timeline, "video", clips)],
  });
const relevance: Record<string, number> = { budget: 80, result: 95, intro: 20, aside: 5, bye: 5 };
const scores = topics.map((topic, unit) => ({
  unit,
  relevance: relevance[topic]!,
  clarity: 70,
  hook: unit === 7 ? 99 : 30,
}));
const input = {
  clipId: ids.caption,
  sourceSha256: "a".repeat(64),
  analysisSha256: "b".repeat(64),
  targetDurationUs: String(14 * S),
  maxUnits: 40,
  scores,
};
function setup(timeline = timelineOf(), speech = words, stored?: CaptionEvidenceReader) {
  let reads = 0,
    assetAllowed = true;
  const authority: ToolAuthority = {
    async authorize(call, permissions) {
      if (
        call.callerId !== ids.owner ||
        (call.resource.kind === "asset" && (!assetAllowed || call.resource.id !== ids.tool)) ||
        permissions.includes("render.create")
      )
        throw new ToolError("denied");
    },
    timeline: async () => timeline,
  };
  const registry = registerHighlightTools(new ToolRegistry(), authority, {
    async read(project, asset, source, document, signal) {
      reads++;
      if (stored) return stored.read(project, asset, source, document, signal);
      if (asset !== ids.tool || source !== input.sourceSha256 || document !== input.analysisSha256)
        throw new ToolError("invalid_subject");
      return { version: "1.2.0", durationUs, words: speech };
    },
  });
  const executor = new ToolExecutor(registry, authority, new MemoryAudit());
  return {
    run: (change: Record<string, unknown> = {}, execution = id(100), signal?: AbortSignal) =>
      executor.executeWithIdentity(
        execution,
        {
          ...HIGHLIGHT_TOOL,
          callerId: ids.owner,
          projectId: ids.project,
          resource: { kind: "timeline", id: ids.timeline },
          input: { ...input, ...change },
        },
        "no_run",
        signal,
      ),
    reads: () => reads,
    denyAsset: () => {
      assetAllowed = false;
    },
  };
}
interface Output {
  basisSha256: string;
  durationUs: string;
  requestedDurationUs: string;
  selection: { unit: number; role: string; piece: number; relevance: number }[];
  pieces: { startUs: string; endUs: string }[];
}
const failsWith = (code: string) => (error: unknown) =>
  error instanceof ToolError && error.code === code;

test("the manifest is closed, local, free and mutating, and the largest input fits a run", () => {
  const m = highlightToolManifest();
  assert.deepEqual([m.name, m.version], ["editing.select-highlights", "1.0.0"]);
  assert.deepEqual([m.mutating, m.maximumCostMicros], [true, 0]);
  const largest = Array.from({ length: 240 }, (_, unit) => ({
    unit,
    relevance: 100,
    clarity: 100,
    hook: 100,
  }));
  assert.ok(
    Buffer.byteLength(canonicalJson({ ...input, scores: largest })) < MAX_RUN_ARGUMENT_BYTES,
  );
});

test("scores become a hook-first cut within 10% of the duration, at word boundaries", async () => {
  const before = timelineOf(),
    { commands, output } = await setup(before).run(),
    o = output as Output;
  assert.equal(o.basisSha256, contentHash(before.toSnapshot()));
  assert.deepEqual(
    commands.map((c) => c.type),
    [...o.pieces.map(() => "InsertClip"), "DeleteRange"],
  );
  assert.equal(commands[0]!.id, id(100));
  assert.equal(new Set(commands.map((c) => c.id)).size, commands.length);
  const after = commands.reduce((t, c) => applyCommand(t, c).timeline, before),
    clips = after.tracks[0]!.clips;
  assert.equal(String(after.composition.durationUs), o.durationUs);
  assert.ok(Math.abs(Number(o.durationUs) - 14 * S) <= 1.4 * S);
  assert.deepEqual(
    clips.map((c) => [String(c.inPoint), String(c.outPoint)]),
    o.pieces.map((p) => [p.startUs, p.endUs]),
  );
  // The strongest hook opens the result and the other relevant units follow in source order.
  assert.deepEqual(
    o.selection.map((u) => [u.unit, u.role]),
    [
      [7, "hook"],
      [1, "body"],
      [2, "body"],
      [5, "body"],
    ],
  );
  assert.deepEqual(
    o.selection.map((u) => u.piece),
    [0, 1, 1, 2],
  );
  const rate = before.composition.frameRate;
  let at = 0n;
  for (const c of clips) {
    assert.equal(c.timelineStartUs, at);
    at = c.timelineEndUs;
    for (const time of [c.inPoint, c.outPoint, c.timelineStartUs, c.timelineEndUs])
      assert.equal(frameTime(firstFrameFrom(time, rate), rate), time);
    for (const w of words)
      for (const cut of [c.inPoint, c.outPoint])
        assert.ok(!(BigInt(w.startUs) < cut && cut < BigInt(w.endUs)));
    assert.deepEqual([c.volumeDb, c.effects[0]!.value], [-3, 0.5]);
  }
});

test("a maximum duration narrows the accepted range and never widens it", async () => {
  const free = (await setup().run()).output as Output;
  const cap = BigInt(free.durationUs) - 1n;
  assert.ok(cap >= BigInt(12.6 * S), "the cap has to leave room inside the tolerance");
  const capped = (await setup().run({ maximumDurationUs: String(cap) })).output as Output;
  assert.ok(BigInt(capped.durationUs) <= cap);
  assert.ok(Math.abs(Number(capped.durationUs) - 14 * S) <= 1.4 * S);
  assert.deepEqual((await setup().run({ maximumDurationUs: String(60 * S) })).output, free);
  await assert.rejects(
    setup().run({ maximumDurationUs: String(12 * S) }),
    failsWith("highlight_invalid_target"),
  );
  await assert.rejects(setup().run({ maximumDurationUs: "60.0" }), failsWith("invalid_input"));
});

test("a proposal is deterministic for one execution and distinct for another", async () => {
  const text = async (execution: string) =>
    (await setup().run({}, execution)).commands.map(serializeCommand);
  assert.deepEqual(await text(id(100)), await text(id(100)));
  assert.notDeepEqual(await text(id(100)), await text(id(101)));
});

test("only the visible part of the source is used, wherever the clip and composition end", async () => {
  const before = timelineOf(
    [clipOf(String(7 * S), String(30 * S), ids.caption, "1234567")],
    BigInt(40 * S) + 1n,
  );
  const evidence = { version: "1.2.0", durationUs, words };
  const units = segmentHighlightUnits(highlightSource(before, ids.caption, evidence), {
    targetUs: 10n * 1_000_000n,
    maxUnits: 40,
  });
  assert.ok(units.ok);
  const { commands, output } = await setup(before).run({
    targetDurationUs: String(10 * S),
    scores: units.units.map((u) => ({ unit: u.index, relevance: 50, clarity: 50, hook: 50 })),
  });
  const after = commands.reduce((t, c) => applyCommand(t, c).timeline, before);
  assert.equal(String(after.composition.durationUs), (output as Output).durationUs);
  assert.equal(after.tracks[0]!.clips[0]!.timelineStartUs, 0n);
  for (const c of after.tracks[0]!.clips)
    assert.ok(c.inPoint >= BigInt(7 * S) && c.outPoint <= BigInt(30 * S));
});

test("captions stay bound to the same source words", async () => {
  const caption = {
    schemaVersion: "1.0.0" as const,
    id: id(50),
    createdBy: ids.owner,
    assetId: ids.tool,
    sourceSha256: input.sourceSha256,
    sourceDurationUs: durationUs,
    evidence: {
      kind: "media-analysis" as const,
      documentSha256: input.analysisSha256,
      version: "1.2.0",
    },
    style: DEFAULT_CAPTION_STYLE,
    rules: { maxCharacters: 32, maxLines: 2, maxCharactersPerSecond: 24, minDurationUs: "500000" },
    blocks: [{ startUs: words[9]!.startUs, endUs: words[10]!.endUs, lines: [words.slice(9, 11)] }],
  };
  const before = applyCommand(
    timelineOf(),
    AddTimedCaption(id(51), ids.timeline, { caption }),
  ).timeline;
  const { commands } = await setup(before).run();
  const after = commands.reduce((t, c) => applyCommand(t, c).timeline, before);
  assert.deepEqual(after.captionsV1, before.captionsV1);
});

test("a duration that cannot be reached is a typed refusal without a proposal", async () => {
  await assert.rejects(
    setup().run({ targetDurationUs: String(60 * S) }),
    failsWith("highlight_source_too_short"),
  );
  await assert.rejects(setup(timelineOf(), []).run(), failsWith("highlight_no_transcript"));
  for (const targetDurationUs of ["2999999", "600000001"])
    await assert.rejects(setup().run({ targetDurationUs }), failsWith("highlight_invalid_target"));
});

test("a completed analysis without a recognized word is no_transcript from the real reader", async () => {
  const absent = { status: "not_available" },
    segment = { id: "s0", text: "[music]", startUs: "0", endUs: String(S), words: [] };
  for (const segments of [[], [segment]]) {
    const document = {
      schemaVersion: "1.2.0",
      mediaAssetId: ids.tool,
      source: { sha256: input.sourceSha256, durationUs },
      provenance: { producer: "constructed-fixture", producerVersion: "1" },
      sections: {
        metadata: absent,
        transcript: {
          status: "completed",
          data: { language: "en", segments },
          provenance: {
            analyzer: "constructed-fixture",
            analyzerVersion: "1",
            sourceSha256: input.sourceSha256,
            configurationSha256: "b".repeat(64),
            model: { name: "faster-whisper-small", version: "1", sha256: "c".repeat(64) },
          },
        },
        audio: absent,
        scenes: absent,
        faces: absent,
        objects: absent,
      },
    };
    const reader = new PostgresCaptionEvidence({
        query: async () => ({
          rows: [
            {
              document: JSON.stringify(document),
              document_sha256: null,
              document_text_sha256: null,
              source_sha256: input.sourceSha256,
              duration: durationUs,
            },
          ],
        }),
      } as unknown as ConstructorParameters<typeof PostgresCaptionEvidence>[0]),
      analysisSha256 = contentHash(document);
    const evidence = await reader.read(
      ids.project,
      ids.tool,
      input.sourceSha256,
      analysisSha256,
      new AbortController().signal,
    );
    assert.deepEqual(evidence, { version: "1.2.0", durationUs, words: [] });
    await assert.rejects(
      setup(timelineOf(), words, reader).run({ analysisSha256 }),
      failsWith("highlight_no_transcript"),
    );
  }
});

test("unknown units, duplicates and stale or foreign evidence are refused", async () => {
  const [first] = scores;
  for (const bad of [
    [...scores, { ...first!, unit: 200 }],
    [first, first],
  ])
    await assert.rejects(setup().run({ scores: bad }), failsWith("invalid_input"));
  await assert.rejects(
    setup().run({ analysisSha256: "c".repeat(64) }),
    failsWith("invalid_subject"),
  );
  await assert.rejects(setup().run({ clipId: id(9) }), failsWith("invalid_subject"));
  const denied = setup();
  denied.denyAsset();
  await assert.rejects(denied.run(), failsWith("denied"));
  assert.equal(denied.reads(), 0);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(setup().run({}, id(100), stopped.signal));
});

test("a timeline with more than the one clip is refused, because the cut replaces everything", async () => {
  const half = String(16 * S);
  const two = timelineOf([
    clipOf("0", half),
    new Clip(id(6), ids.track, half, durationUs, { sourceId: ids.tool, timelineStartUs: half }),
  ]);
  await assert.rejects(setup(two).run(), failsWith("invalid_subject"));
});
