import {
  AddZoom,
  DomainError,
  MAX_ZOOM_INTENSITY,
  MIN_ZOOM_INTENSITY,
  ZOOM_EASINGS,
  applyCommand,
  planZoom,
  type ZoomEasing,
} from "@editagent/domain";
import { fragmentId } from "./editing-tools.js";
import { withAbort, type ToolAuthority } from "./executor.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import {
  readSubjectTrack,
  type SubjectReference,
  type SubjectTrackReader,
} from "./subject-evidence.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";

interface ZoomInput {
  readonly clipId: string;
  readonly startUs: string;
  readonly endUs: string;
  readonly easeInUs: string;
  readonly easeOutUs: string;
  readonly easing: ZoomEasing;
  readonly intensity: number;
  readonly subjects: readonly SubjectReference[];
  readonly point?: { readonly xPermille: number; readonly yPermille: number };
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
const us = {
  type: "string",
  minLength: 1,
  maxLength: 16,
  pattern: `^0${END}|^[1-9]${END}|^[1-9][0-9]+${END}`,
};
const literal = (...values: string[]) => ({
  type: "string",
  enum: values,
  maxLength: Math.max(...values.map((v) => v.length)),
});
const integer = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const list = (items: unknown, maxItems: number, minItems = 0) => ({
  type: "array",
  minItems,
  maxItems,
  items,
});
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
): JsonSchema => ({ type: "object", additionalProperties: false, properties, required });
const move = {
  startUs: us,
  endUs: us,
  easeInUs: us,
  easeOutUs: us,
  easing: literal(...ZOOM_EASINGS),
  intensity: { type: "number", minimum: MIN_ZOOM_INTENSITY, maximum: MAX_ZOOM_INTENSITY },
};
const input = {
  clipId: id,
  ...move,
  subjects: list(object({ assetId: id, sourceSha256: hash, trackSha256: hash }), 1),
  point: object({ xPermille: integer(0, 1000), yPermille: integer(0, 1000) }),
};
const part = integer(0, 1_000_000);

export function zoomToolManifest(): ToolManifest {
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000400",
    name: "editing.add-zoom",
    version: "1.0.0",
    description:
      "Propose one zoom on a picture clip, in source microseconds: a move in, a hold and a move out, where 0 is a hard punch-in. It is anchored at a point of the visible frame, else at the named persisted subject track, else at the center. The subject is never cropped: when it needs more room, the zoom is weaker than the intensity. Reframe first. No detection and no render.",
    inputSchema: object(
      input,
      Object.keys(input).filter((key) => key !== "point"),
    ),
    outputSchema: object({
      schemaVersion: integer(1, 1),
      kind: literal("timeline-proposal"),
      basisSha256: hash,
      commands: list(
        object({
          schemaVersion: integer(6, 6),
          id,
          timelineId: id,
          type: literal("AddZoom"),
          payload: object({
            clipId: id,
            effectId: id,
            zoom: object({
              schemaVersion: literal("1.0.0"),
              ...move,
              window: object({ x: part, y: part, size: part }),
            }),
          }),
        }),
        1,
        1,
      ),
    }),
    permissions: ["project.read", "timeline.propose", "asset.read", "analysis.read"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    timeoutMs: 10_000,
    mutating: true,
    validationRules: [],
  };
}
class ZoomTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly tracks: SubjectTrackReader,
  ) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const result = this.propose(input as ZoomInput, context, controller.signal)
      .catch((error) => {
        if (error instanceof DomainError) throw new ToolError("invalid_commands");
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
    input: ZoomInput,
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
    const clip = timeline.tracks
        .filter((t) => t.kind === "video" || t.kind === "overlay")
        .flatMap((t) => t.clips)
        .find((c) => c.id === input.clipId),
      source = timeline.sources.find((s) => s.id === clip?.sourceId);
    if (!clip || !source) throw new ToolError("invalid_input");
    await withAbort(
      this.authority.authorize({ ...context, resource: { kind: "asset", id: source.id } }, [
        "project.read",
        "asset.read",
      ]),
      signal,
    );
    const { clipId, subjects, point, ...move } = input,
      subject = subjects[0];
    // Another source's track would claim to protect a subject that this clip does not show.
    if (subject && (subject.assetId !== source.id || source.kind !== "video"))
      throw new ToolError("invalid_input");
    const track = subject
        ? await readSubjectTrack(
            this.authority,
            this.tracks,
            context,
            subject,
            String(source.durationUs),
            signal,
          )
        : null,
      zoom = planZoom({
        ...move,
        track,
        reframe: clip.effects.find((e) => e.reframe)?.reframe ?? null,
        composition: timeline.composition,
        point: point ? { x: point.xPermille / 1000, y: point.yPermille / 1000 } : null,
      }),
      command = AddZoom(context.executionId, timeline.id, {
        clipId,
        effectId: fragmentId(context.executionId, `zoom:${clipId}`),
        zoom,
      });
    applyCommand(timeline, command);
    signal.throwIfAborted();
    return {
      costMicros: 0,
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(timeline.toSnapshot()),
        commands: [command],
      },
    };
  }
}
export function registerZoomTool(
  registry: ToolRegistry,
  authority: ToolAuthority,
  tracks: SubjectTrackReader,
): ToolRegistry {
  registry.register(zoomToolManifest(), {
    mode: "in-process",
    tool: new ZoomTool(authority, tracks),
  });
  return registry;
}
