import { createHash } from "node:crypto";
import {
  DeleteRange,
  DomainError,
  HIGHLIGHT_MAX_PIECES,
  HIGHLIGHT_MAX_UNITS,
  InsertClip,
  applyCommand,
  createUuidV7,
  projectTimedCaptions,
  selectHighlights,
  serializeCommand,
  type EditCommand,
  type HighlightScore,
  type HighlightSelection,
  type HighlightSource,
  type Timeline,
} from "@editagent/domain";
import type { CaptionEvidenceReader } from "./caption-tools.js";
import {
  type ITool,
  type ToolContext,
  type ToolManifest,
  type ToolRegistry,
  type ToolResult,
} from "./registry.js";
import { withAbort, type ToolAuthority } from "./executor.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";

export const HIGHLIGHT_TOOL = Object.freeze({
  name: "editing.select-highlights",
  version: "1.0.0",
} as const);

const hex = (n: number) => "[0-9a-f]".repeat(n);
const END = "$(?![\\s\\S])";
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: `^[0-9a-f]+${END}` };
const us = {
  type: "string",
  minLength: 1,
  maxLength: 10,
  pattern: `^0${END}|^[1-9]${END}|^[1-9][0-9]+${END}`,
};
const integer = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const object = (properties: Record<string, unknown>, optional: Record<string, unknown> = {}) => ({
  type: "object",
  additionalProperties: false,
  properties: { ...properties, ...optional },
  required: Object.keys(properties),
});
const list = (maxItems: number, items: unknown) => ({
  type: "array",
  minItems: 1,
  maxItems,
  items,
});
const score = {
  unit: integer(0, HIGHLIGHT_MAX_UNITS - 1),
  relevance: integer(0, 100),
  clarity: integer(0, 100),
  hook: integer(0, 100),
};

export function highlightToolManifest(): ToolManifest {
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000200",
    ...HIGHLIGHT_TOOL,
    description:
      "Propose a highlight cut of one clip near a requested duration from scores for its transcript units. The tool derives every cut from persisted word timings; no inference or render.",
    // Scores and identities only: a caller can rank units but cannot state a time or a text.
    inputSchema: object(
      {
        clipId: id,
        sourceSha256: hash,
        analysisSha256: hash,
        targetDurationUs: us,
        maxUnits: integer(1, HIGHLIGHT_MAX_UNITS),
        scores: list(HIGHLIGHT_MAX_UNITS, object(score)),
      },
      // The cap of a platform. It can only shorten the accepted range.
      { maximumDurationUs: us },
    ) as JsonSchema,
    // Commands are canonical serialized v1 commands. parseCommand validates each one again
    // before a commit, as for the caption tools.
    outputSchema: object({
      schemaVersion: { type: "integer", const: 1 },
      kind: { type: "string", const: "timeline-proposal", maxLength: 17 },
      basisSha256: hash,
      commands: list(HIGHLIGHT_MAX_PIECES + 1, { type: "string", minLength: 1, maxLength: 65_536 }),
      requestedDurationUs: us,
      durationUs: us,
      // Why each part is in the result, in output order.
      selection: list(
        HIGHLIGHT_MAX_UNITS,
        object({
          ...score,
          piece: integer(0, HIGHLIGHT_MAX_PIECES - 1),
          role: { type: "string", enum: ["hook", "body"], maxLength: 4 },
          shortened: { type: "boolean" },
        }),
      ),
      pieces: list(HIGHLIGHT_MAX_PIECES, object({ startUs: us, endUs: us })),
    }) as JsonSchema,
    permissions: ["project.read", "timeline.propose", "asset.read", "analysis.read"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    timeoutMs: 10_000,
    mutating: true,
    validationRules: [],
  };
}

/** What selection may read: the words of the clip's source and the part of it that is shown. */
export function highlightSource(
  timeline: Timeline,
  clipId: string,
  evidence: Awaited<ReturnType<CaptionEvidenceReader["read"]>>,
): HighlightSource {
  const clip = highlightClip(timeline, clipId),
    source = timeline.sources.find((s) => s.id === clip.sourceId);
  if (!source || evidence.durationUs !== String(source.durationUs))
    throw new ToolError("invalid_subject");
  return {
    words: evidence.words.map((w) => ({
      text: w.text,
      startUs: BigInt(w.startUs),
      endUs: BigInt(w.endUs),
    })),
    window: { startUs: clip.inPoint, endUs: clip.outPoint },
    frameRate: timeline.composition.frameRate,
  };
}
/** The result replaces the whole timeline, so the clip has to be the only one in it. */
export function highlightClip(timeline: Timeline, clipId: string) {
  const clips = timeline.tracks.flatMap((t) => t.clips),
    clip = clips[0];
  if (clips.length !== 1 || !clip || clip.id !== clipId || clip.kind !== "video" || !clip.sourceId)
    throw new ToolError("invalid_subject");
  return { sourceId: clip.sourceId as string, inPoint: clip.inPoint, outPoint: clip.outPoint };
}

/** Stable identities from the execution lease; a replay never generates random ones. */
function derivedId(execution: string, label: string): string {
  return createUuidV7(
    Number(BigInt("0x" + execution.replaceAll("-", "").slice(0, 12))),
    createHash("sha256").update(`${execution}:highlight-v1:${label}`).digest().subarray(0, 10),
  );
}
/** Places the pieces after the current end, then removes everything before them. That moves each
 * piece to its own offset, which is on a frame. */
function commandsFor(
  timeline: Timeline,
  clipId: string,
  selection: Extract<HighlightSelection, { ok: true }>,
  execution: string,
): readonly EditCommand[] {
  const clip = timeline.tracks
      .flatMap((t) => t.clips)
      .find((c) => c.id === clipId)!
      .toSnapshot(),
    base = timeline.composition.durationUs;
  const inserts = selection.pieces.map((piece, n) => {
    const newClip = derivedId(execution, `clip-${n}`),
      command = InsertClip(n ? derivedId(execution, `command-${n}`) : execution, timeline.id, {
        clip: {
          ...clip,
          id: newClip,
          inPoint: String(piece.startUs),
          outPoint: String(piece.endUs),
          timelineStartUs: String(base + piece.offsetUs),
          effects: clip.effects.map((e, i) => ({
            ...e,
            id: derivedId(execution, `effect-${n}-${i}`),
            clipId: newClip,
          })),
        },
      });
    return command;
  });
  return [
    ...inserts,
    DeleteRange(derivedId(execution, "ripple"), timeline.id, {
      startUs: "0",
      endUs: String(base),
      fragments: [],
    }),
  ];
}

interface HighlightInput {
  readonly clipId: string;
  readonly sourceSha256: string;
  readonly analysisSha256: string;
  readonly targetDurationUs: string;
  readonly maximumDurationUs?: string;
  readonly maxUnits: number;
  readonly scores: readonly HighlightScore[];
}
class HighlightTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly evidence: CaptionEvidenceReader,
  ) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const result = this.propose(input as HighlightInput, context, controller.signal)
      .catch((error) => {
        if (error instanceof DomainError) throw new ToolError("invalid_input");
        throw error;
      })
      .finally(() => context.signal.removeEventListener("abort", abort));
    const cancel = async () => {
      controller.abort();
      await result.catch(() => undefined);
    };
    return { result, cancel, forceStop: cancel };
  }
  private async propose(
    input: HighlightInput,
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
    const { sourceId } = highlightClip(timeline, input.clipId);
    await withAbort(
      this.authority.authorize({ ...context, resource: { kind: "asset", id: sourceId } }, [
        "project.read",
        "asset.read",
        "analysis.read",
      ]),
      signal,
    );
    const evidence = await withAbort(
      this.evidence.read(
        context.projectId,
        sourceId,
        input.sourceSha256,
        input.analysisSha256,
        signal,
      ),
      signal,
    );
    const selection = selectHighlights(highlightSource(timeline, input.clipId, evidence), {
      targetUs: BigInt(input.targetDurationUs),
      maxUnits: input.maxUnits,
      scores: input.scores,
      ...(input.maximumDurationUs === undefined
        ? {}
        : { maximumUs: BigInt(input.maximumDurationUs) }),
    });
    if (!selection.ok) throw new ToolError(`highlight_${selection.refusal.code}`);
    const commands = commandsFor(timeline, input.clipId, selection, context.executionId);
    const result = commands.reduce((t, c) => applyCommand(t, c).timeline, timeline);
    // Captions follow their source words; refuse a cut that would leave them unreadable.
    if (result.captionsV1.length) projectTimedCaptions(result.toSnapshot());
    const scoreOf = new Map(input.scores.map((s) => [s.unit, s]));
    signal.throwIfAborted();
    return {
      costMicros: 0,
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(timeline.toSnapshot()),
        commands: commands.map(serializeCommand),
        requestedDurationUs: input.targetDurationUs,
        durationUs: String(selection.durationUs),
        selection: selection.pieces.flatMap((piece, n) =>
          piece.units.map(({ unit, role, shortened }) => ({
            ...scoreOf.get(unit)!,
            piece: n,
            role,
            shortened,
          })),
        ),
        pieces: selection.pieces.map((p) => ({
          startUs: String(p.startUs),
          endUs: String(p.endUs),
        })),
      },
    };
  }
}
export function registerHighlightTools(
  registry: ToolRegistry,
  authority: ToolAuthority,
  evidence: CaptionEvidenceReader,
): ToolRegistry {
  registry.register(highlightToolManifest(), {
    mode: "in-process",
    tool: new HighlightTool(authority, evidence),
  });
  return registry;
}
