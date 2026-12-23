import {
  DomainError,
  MAX_CLIP_REFRAME_POINTS,
  MAX_TIMELINE_REFRAME_POINTS,
  REFRAME_ASPECTS,
  ReframeTimeline,
  applyCommand,
  parseSubjectTrack,
  planReframe,
  type ReframeAspect,
  type SubjectTrackV1,
} from "@editagent/domain";
import { fragmentId } from "./editing-tools.js";
import { withAbort, type ToolAuthority } from "./executor.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";

/** Port to the persisted subject tracks that US-207 will produce. An implementation checks that
 * the asset still has this source hash and that the stored document has this track hash. */
export interface SubjectTrackReader {
  read(
    project: string,
    asset: string,
    sourceSha256: string,
    trackSha256: string,
    signal: AbortSignal,
  ): Promise<{
    /** Display size from the validated media inspection, not from the track. */
    readonly width: number;
    readonly height: number;
    /** Untrusted detector output. */
    readonly track: unknown;
  }>;
}
interface ReframeInput {
  readonly aspectRatio: ReframeAspect;
  readonly noSubject: "center-crop" | "blurred-background";
  readonly subjects: readonly {
    readonly assetId: string;
    readonly sourceSha256: string;
    readonly trackSha256: string;
  }[];
}
const hex = (n: number) => "[0-9a-f]".repeat(n);
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: "^[0-9a-f]+$(?![\\s\\S])" };
const us = {
  type: "string",
  minLength: 1,
  maxLength: 16,
  pattern: "^0$(?![\\s\\S])|^[1-9]$(?![\\s\\S])|^[1-9][0-9]+$(?![\\s\\S])",
};
const literal = (...values: string[]) => ({
  type: "string",
  enum: values,
  maxLength: Math.max(...values.map((v) => v.length)),
});
const version = (value: number) => ({ type: "integer", const: value });
const size = { type: "integer", minimum: 2, maximum: 16384 };
const pixel = { type: "number", minimum: 0, maximum: 16384 };
const array = (items: unknown, maxItems: number, minItems = 0) => ({
  type: "array",
  minItems,
  maxItems,
  items,
});
const object = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
): JsonSchema => ({ type: "object", additionalProperties: false, properties, required });
const aspect = literal(...Object.keys(REFRAME_ASPECTS));
const reframe = object(
  {
    schemaVersion: literal("1.0.0"),
    aspect,
    source: object({ width: size, height: size }),
    segments: array(
      object({
        startUs: us,
        endUs: us,
        layout: literal("track", "center", "blur"),
        keyframes: array(object({ atUs: us, x: pixel, y: pixel }), MAX_CLIP_REFRAME_POINTS),
      }),
      MAX_CLIP_REFRAME_POINTS,
      1,
    ),
  },
  ["schemaVersion", "aspect", "segments"],
);

export function reframeToolManifest(): ToolManifest {
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000102",
    name: "editing.reframe-video",
    version: "1.0.0",
    description:
      "Propose a new output aspect ratio for the whole timeline. Clips follow the named persisted subject track; ranges without a subject use the chosen fallback. No detection and no render.",
    inputSchema: object({
      aspectRatio: aspect,
      noSubject: literal("center-crop", "blurred-background"),
      subjects: array(object({ assetId: id, sourceSha256: hash, trackSha256: hash }), 16),
    }),
    outputSchema: object({
      schemaVersion: version(1),
      kind: literal("timeline-proposal"),
      basisSha256: hash,
      commands: array(
        object({
          schemaVersion: version(3),
          id,
          timelineId: id,
          type: literal("ReframeTimeline"),
          payload: object({
            aspect,
            clips: array(object({ clipId: id, effectId: id, reframe }), 2048, 1),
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
    timeoutMs: 10000,
    mutating: true,
    validationRules: [],
  };
}
class ReframeTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly tracks: SubjectTrackReader,
  ) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const result = this.propose(input as ReframeInput, context, controller.signal)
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
    input: ReframeInput,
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
    const clips = timeline.tracks
      .filter((t) => t.kind === "video" || t.kind === "overlay")
      .flatMap((t) => t.clips);
    if (clips.length === 0) throw new ToolError("invalid_input");
    // The command changes every picture clip, so the caller has to be allowed to read them all.
    const shown = new Set<string>(clips.map((c) => c.sourceId!));
    for (const asset of shown)
      await withAbort(
        this.authority.authorize({ ...context, resource: { kind: "asset", id: asset } }, [
          "project.read",
          "asset.read",
        ]),
        signal,
      );
    const tracks = new Map<string, SubjectTrackV1>();
    for (const subject of input.subjects) {
      const source = timeline.sources.find((s) => s.id === subject.assetId);
      if (tracks.has(subject.assetId) || !shown.has(subject.assetId) || source?.kind !== "video")
        throw new ToolError("invalid_input");
      await withAbort(
        this.authority.authorize({ ...context, resource: { kind: "asset", id: subject.assetId } }, [
          "project.read",
          "asset.read",
          "analysis.read",
        ]),
        signal,
      );
      const evidence = await withAbort(
        this.tracks.read(
          context.projectId,
          subject.assetId,
          subject.sourceSha256,
          subject.trackSha256,
          signal,
        ),
        signal,
      );
      tracks.set(subject.assetId, boundTrack(evidence, subject, String(source.durationUs)));
    }
    const maxPoints = Math.floor(MAX_TIMELINE_REFRAME_POINTS / clips.length),
      command = ReframeTimeline(context.executionId, timeline.id, {
        aspect: input.aspectRatio,
        clips: clips.map((clip) => ({
          clipId: clip.id,
          effectId: fragmentId(context.executionId, `reframe:${clip.id}`),
          reframe: planReframe({
            track: tracks.get(clip.sourceId!) ?? null,
            inPoint: clip.inPoint,
            outPoint: clip.outPoint,
            aspect: input.aspectRatio,
            frameRate: timeline.composition.frameRate,
            noSubject: input.noSubject === "center-crop" ? "center" : "blur",
            maxPoints,
          }),
        })),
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
/** The track has to describe exactly the source that the timeline shows. */
function boundTrack(
  evidence: Awaited<ReturnType<SubjectTrackReader["read"]>>,
  subject: ReframeInput["subjects"][number],
  durationUs: string,
): SubjectTrackV1 {
  let track: SubjectTrackV1;
  try {
    track = parseSubjectTrack(evidence.track);
  } catch {
    throw new ToolError("invalid_subject");
  }
  if (
    track.assetId !== subject.assetId ||
    track.sourceSha256 !== subject.sourceSha256 ||
    track.sourceDurationUs !== durationUs ||
    track.width !== evidence.width ||
    track.height !== evidence.height
  )
    throw new ToolError("invalid_subject");
  return track;
}
export function registerReframeTool(
  registry: ToolRegistry,
  authority: ToolAuthority,
  tracks: SubjectTrackReader,
): ToolRegistry {
  registry.register(reframeToolManifest(), {
    mode: "in-process",
    tool: new ReframeTool(authority, tracks),
  });
  return registry;
}
