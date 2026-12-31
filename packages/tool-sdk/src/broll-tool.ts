/** US-413: `editing.insert-broll` puts licensed footage over what the speaker talks about. */
import {
  AddBroll,
  BROLL_DENSITIES,
  BROLL_LIMITS,
  DomainError,
  applyCommand,
  brollMoments,
  faceCriticalRanges,
  placeBroll,
  serializeCommand,
  shownRange,
  type BrollDensity,
  type BrollFootage,
  type FaceObservation,
  type HighlightWord,
  type SourceRange,
  type Timeline,
} from "@editagent/domain";
import { assetSearchText, type AssetSearch } from "./asset-search.js";
import { fragmentId } from "./editing-tools.js";
import { withAbort, type ToolAuthority } from "./executor.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";

/** Port to the stored analysis of a source of the project. */
export interface BrollEvidenceReader {
  /** An implementation checks both hashes. `faces` is null when nothing has looked for them, which is
   * not the same as a video without faces. */
  broll(
    project: string,
    asset: string,
    sourceSha256: string,
    analysisSha256: string,
    signal: AbortSignal,
  ): Promise<{
    readonly durationUs: string;
    readonly words: readonly HighlightWord[];
    readonly faces: readonly FaceObservation[] | null;
  }>;
}
/** Port to the footage of the shared asset registry that a tool may choose without a person. */
export interface BrollLibrary {
  /** What fits the text, the best match first. Empty when nothing fits well enough. */
  find(project: string, text: string, signal: AbortSignal): Promise<readonly BrollFootage[]>;
}
interface SourceReference {
  readonly assetId: string;
  readonly sourceSha256: string;
  readonly analysisSha256: string;
}
interface BrollInput {
  readonly density: BrollDensity;
  readonly sources: readonly SourceReference[];
}

/** Below this the best match is only the least bad one, and a wrong picture is worse than none. The
 * score is the sum of two cosines, so it is good for exactly these models: docs/contracts/broll.md
 * has the measurement, and a change of a model needs a new one. */
export const BROLL_MIN_SCORE = 0.4;
const MATCHES = 8;
/** A render stages at most 512 MiB for all of its sources. */
const MAX_BYTES = 128n * 1024n * 1024n;
const MAX_SOURCES = 8;
const MAX_COMMAND = 65_536;

/** Footage by meaning. Only a pack that a person has reviewed counts, because nobody looks at the
 * picture before it is in the video. */
export function searchedBroll(search: AssetSearch): BrollLibrary {
  return {
    async find(project, raw, signal) {
      const text = assetSearchText(raw);
      if (!text) return [];
      const { hits } = await search.search(
        {
          projectId: project,
          text,
          category: "broll",
          minDurationUs: BROLL_LIMITS.minClipUs,
          reviewedOnly: true,
          limit: MATCHES,
        },
        signal,
      );
      return hits.flatMap(({ assetId, score, durationUs, width, height, byteSize }) =>
        score < BROLL_MIN_SCORE || width === null || height === null
          ? []
          : [
              {
                assetId,
                kind: durationUs === null ? ("image" as const) : ("video" as const),
                durationUs,
                width,
                height,
                byteSize,
              },
            ],
      );
    },
  };
}

const hex = (n: number) => "[0-9a-f]".repeat(n);
const END = "$(?![\\s\\S])";
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: `^[0-9a-f]+${END}` };
const object = (properties: Record<string, unknown>): JsonSchema => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
export const INSERT_BROLL_TOOL = Object.freeze({ name: "editing.insert-broll", version: "1.0.0" });
export const brollToolManifest = (): ToolManifest => ({
  schemaVersion: 1,
  id: "018fe277-6ec0-7000-8000-218222000700",
  ...INSERT_BROLL_TOOL,
  description:
    "Propose B-roll from the licensed library on an overlay track of its own, where it shows what is said. It names the detected speech and faces of every video source, and chooses the moments, the clips of two to four seconds and their crop itself. The first three seconds of speech, close-ups and faces that appear stay visible. light keeps the speaker in view for most of the video. Replaces earlier B-roll. No render.",
  inputSchema: object({
    density: { type: "string", enum: Object.keys(BROLL_DENSITIES), maxLength: 5 },
    sources: {
      type: "array",
      minItems: 1,
      maxItems: MAX_SOURCES,
      items: object({ assetId: id, sourceSha256: hash, analysisSha256: hash }),
    },
  }),
  outputSchema: object({
    schemaVersion: { type: "integer", const: 1 },
    kind: { type: "string", const: "timeline-proposal", maxLength: 17 },
    basisSha256: hash,
    // One canonical serialized v8 command; parseCommand validates it again before a commit.
    commands: {
      type: "array",
      minItems: 1,
      maxItems: 1,
      items: { type: "string", minLength: 1, maxLength: MAX_COMMAND },
    },
  }),
  permissions: ["project.read", "timeline.propose", "asset.read", "analysis.read"],
  capabilities: ["editing"],
  estimatedCostMicros: 0,
  maximumCostMicros: 0,
  // One search for each moment. The first one of an AI worker also loads its models. A run has 120 s
  // before its render, and an AI worker that is away must not use them up for an optional stage.
  timeoutMs: 30_000,
  mutating: true,
  validationRules: [],
});

class BrollTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly evidence: BrollEvidenceReader,
    private readonly library: BrollLibrary,
  ) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const result = this.propose(input as BrollInput, context, controller.signal)
      .catch((error) => {
        if (error instanceof DomainError) throw new ToolError("invalid_commands");
        throw error;
      })
      .finally(() => context.signal.removeEventListener("abort", abort));
    // A search that runs deletes its query before it ends.
    const cancel = async () => {
      controller.abort();
      await result.catch(() => undefined);
    };
    return { result, cancel, forceStop: cancel };
  }
  private async propose(
    input: BrollInput,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    signal.throwIfAborted();
    if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
    const timeline = await withAbort(
      this.authority.timeline(context.projectId, context.resource.id),
      signal,
    );
    if (timeline.id !== context.resource.id || timeline.projectId !== context.projectId)
      throw new ToolError("denied");
    const { composition } = timeline,
      { words, faces } = await this.spoken(input.sources, timeline, context, signal),
      { hookEndUs, moments } = brollMoments(words, composition, [
        ...faces,
        ...otherOverlays(timeline),
      ]),
      found: (readonly BrollFootage[])[] = [];
    // One after the other: the AI worker answers them one at a time in any case.
    for (const { query } of moments)
      found.push(await this.library.find(context.projectId, query, signal));
    const placed = placeBroll(
      moments,
      found,
      input.density,
      {
        ...composition,
        identify: (n, part) => fragmentId(context.executionId, `broll-${part}:${n}`),
      },
      MAX_BYTES,
    );
    if (!placed.length) throw new ToolError("broll_no_match");
    const command = AddBroll(context.executionId, timeline.id, {
        broll: {
          schemaVersion: "1.0.0",
          trackId: fragmentId(context.executionId, "broll-track"),
          hookEndUs: String(hookEndUs),
        },
        sources: placed.map(({ footage }) => ({
          id: footage.assetId,
          kind: footage.kind,
          durationUs: String(footage.durationUs ?? BROLL_LIMITS.maxClipUs),
        })),
        clips: placed.map(({ clip }) => clip),
      }),
      serialized = serializeCommand(command);
    if (serialized.length > MAX_COMMAND) throw new ToolError("invalid_input");
    applyCommand(timeline, command);
    signal.throwIfAborted();
    return {
      costMicros: 0,
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(timeline.toSnapshot()),
        commands: [serialized],
      },
    };
  }
  /** What the video says and which faces matter, in composition time. Every video that it shows needs
   * evidence: without it, nobody knows whether a hook or a face is covered. */
  private async spoken(
    references: readonly SourceReference[],
    timeline: Timeline,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<{ words: HighlightWord[]; faces: SourceRange[] }> {
    const clips = timeline.tracks
        .filter((t) => t.kind === "video")
        .flatMap((t) => t.clips)
        .sort((a, b) => (a.timelineStartUs < b.timelineStartUs ? -1 : 1)),
      shown = new Set<string>(
        timeline.sources
          .filter((s) => s.kind === "video" && clips.some((c) => c.sourceId === s.id))
          .map((s) => s.id),
      ),
      words: HighlightWord[] = [],
      faces: SourceRange[] = [];
    if (references.length !== shown.size || references.some((r) => !shown.delete(r.assetId)))
      throw new ToolError("invalid_input");
    for (const { assetId, sourceSha256, analysisSha256 } of references) {
      await withAbort(
        this.authority.authorize({ ...context, resource: { kind: "asset", id: assetId } }, [
          "project.read",
          "asset.read",
          "analysis.read",
        ]),
        signal,
      );
      const evidence = await withAbort(
        this.evidence.broll(context.projectId, assetId, sourceSha256, analysisSha256, signal),
        signal,
      );
      if (
        evidence.faces === null ||
        evidence.durationUs !== String(timeline.sources.find((s) => s.id === assetId)!.durationUs)
      )
        throw new ToolError("invalid_subject");
      const critical = faceCriticalRanges(evidence.faces);
      for (const clip of clips.filter((c) => c.sourceId === assetId)) {
        // A word that a cut goes through is not said any more.
        for (const word of evidence.words)
          if (word.startUs >= clip.inPoint && word.endUs <= clip.outPoint)
            words.push({ ...shownRange(word, clip)!, text: word.text });
        faces.push(...critical.flatMap((range) => shownRange(range, clip) ?? []));
      }
    }
    return { words: spokenInOrder(words), faces };
  }
}
/** Two sources can talk at once. The later word then says nothing about the picture. */
function spokenInOrder(words: HighlightWord[]): HighlightWord[] {
  let endUs = 0n;
  return words
    .sort((a, b) => (a.startUs < b.startUs ? -1 : a.startUs > b.startUs ? 1 : 0))
    .filter((word) => {
      if (word.startUs < endUs) return false;
      endUs = word.endUs;
      return true;
    });
}
/** Overlays and graphics that somebody placed on purpose. Earlier B-roll is replaced instead. */
function otherOverlays(timeline: Timeline): SourceRange[] {
  return timeline.tracks
    .filter(
      (t) => (t.kind === "overlay" || t.kind === "graphics") && t.id !== timeline.brollV1?.trackId,
    )
    .flatMap((t) => t.clips.map((c) => ({ startUs: c.timelineStartUs, endUs: c.timelineEndUs })));
}
export function registerBrollTool(
  registry: ToolRegistry,
  authority: ToolAuthority,
  evidence: BrollEvidenceReader,
  library: BrollLibrary,
): ToolRegistry {
  registry.register(brollToolManifest(), {
    mode: "in-process",
    tool: new BrollTool(authority, evidence, library),
  });
  return registry;
}
