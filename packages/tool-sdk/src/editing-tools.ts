import { createHash } from "node:crypto";
import {
  createUuidV7,
  snapToFrame,
  frameRate,
  TrimClip,
  SplitClip,
  applyCommand,
  DeleteRange,
  DomainError,
  MAX_RANGE_REMOVALS,
  RANGE_REMOVAL_SOURCES,
  planRangeRemoval,
  type ClipSnapshot,
  type EditCommand,
  type RangeRemovalSource,
  type Timeline,
} from "@editagent/domain";
import {
  ToolRegistry,
  type ToolManifest,
  type ITool,
  type ToolContext,
  type ToolResult,
} from "./registry.js";
import { type ToolAuthority, withAbort } from "./executor.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";
import type { CaptionEvidenceReader } from "./caption-tools.js";

export const EDITING_TOOL_VERSION = "1.0.0";
export const EDITING_TOOL_NAMES = Object.freeze([
  "trim_video",
  "split_video",
  "concat_clips",
  "crop_video",
  "resize_video",
  "change_speed",
  "normalize_audio",
  // Appended: manifest identities derive from this order.
  "remove_ranges",
] as const);
export type EditingToolName = (typeof EDITING_TOOL_NAMES)[number];
/** Tools that propose Timeline commands in-process; all others create derived media remotely. */
const PROPOSAL_TOOL_NAMES = ["trim_video", "split_video", "remove_ranges"] as const;
export type ProposalToolName = (typeof PROPOSAL_TOOL_NAMES)[number];
export type MediaToolName = Exclude<EditingToolName, ProposalToolName>;
const isProposal = (name: EditingToolName): name is ProposalToolName =>
  (PROPOSAL_TOOL_NAMES as readonly string[]).includes(name);
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${"[a-f0-9]".repeat(8)}-${"[a-f0-9]".repeat(4)}-7${"[a-f0-9]".repeat(3)}-[89ab]${"[a-f0-9]".repeat(3)}-${"[a-f0-9]".repeat(12)}$`,
};
const digits = "^0$(?![\\s\\S])|^[1-9]$(?![\\s\\S])|^[1-9][0-9]+$(?![\\s\\S])";
const us = { type: "string", minLength: 1, maxLength: 10, pattern: digits };
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: "^[0-9a-f]+$(?![\\s\\S])" };
const int = (min: number, max: number) => ({ type: "integer", minimum: min, maximum: max });
const even = (min: number, max: number) => ({ ...int(min, max), multipleOf: 2 });
const obj = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const command = (type: "TrimClip" | "SplitClip") =>
  obj({
    schemaVersion: { type: "integer", const: 1 },
    id,
    timelineId: id,
    type: { type: "string", const: type },
    payload:
      type === "TrimClip"
        ? obj({ clipId: id, startUs: us, endUs: us })
        : obj({
            clipId: id,
            atUs: us,
            rightClipId: id,
            rightEffectIds: { type: "array", maxItems: 32, items: id },
          }),
  });
const rangeWithSource = obj({
  startUs: us,
  endUs: us,
  source: { type: "string", enum: [...RANGE_REMOVAL_SOURCES] },
});
const inputs: Record<EditingToolName, Record<string, unknown>> = {
  trim_video: obj({ clipId: id, startUs: us, endUs: us }),
  split_video: obj({ clipId: id, atUs: us }),
  concat_clips: obj({
    clips: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      items: obj({ assetId: id, startUs: us, endUs: us }),
    },
  }),
  crop_video: obj({
    assetId: id,
    x: even(0, 4096),
    y: even(0, 4096),
    width: even(2, 4096),
    height: even(2, 4096),
  }),
  resize_video: obj({ assetId: id, width: even(2, 4096), height: even(2, 4096) }),
  change_speed: obj({ assetId: id, numerator: int(1, 16), denominator: int(1, 16) }),
  normalize_audio: obj({
    assetId: id,
    targetLufs: { type: "number", minimum: -36, maximum: -14 },
    truePeakDb: { type: "number", minimum: -6, maximum: -1 },
    loudnessRange: { type: "number", minimum: 1, maximum: 20 },
  }),
  remove_ranges: obj(
    {
      clipId: id,
      ranges: {
        type: "array",
        minItems: 1,
        maxItems: MAX_RANGE_REMOVALS,
        items: rangeWithSource,
      },
      paddingUs: us,
      minimumClipUs: us,
      sourceSha256: hash,
      analysisSha256: hash,
    },
    ["clipId", "ranges", "paddingUs", "minimumClipUs"],
  ),
};
const mediaOutput = obj({
  schemaVersion: { type: "integer", const: 1 },
  kind: { type: "string", const: "derived-media" },
  asset: obj({
    id,
    mediaAssetId: id,
    kind: { type: "string", const: "edited-video" },
    createdAt: { type: "string", pattern: digits, maxLength: 16 },
    updatedAt: { type: "string", pattern: digits, maxLength: 16 },
    artifact: obj({
      projectId: id,
      storageKey: { type: "string", minLength: 1, maxLength: 512, pattern: "^projects/" },
      parameterSignature: hash,
      mimeType: { type: "string", const: "video/mp4" },
      byteSize: {
        type: "string",
        pattern: "^[1-9]$(?![\\s\\S])|^[1-9][0-9]+$(?![\\s\\S])",
        maxLength: 10,
      },
      sha256: hash,
      metadata: obj(
        {
          variant: { type: "string", const: "edit" },
          parameters: obj({
            operation: { type: "string", enum: EDITING_TOOL_NAMES.filter((n) => !isProposal(n)) },
            toolVersion: { type: "string", const: EDITING_TOOL_VERSION },
            inputSha256: hash,
            sourceIds: { type: "array", minItems: 1, maxItems: 8, items: id },
            sourceHashes: { type: "array", minItems: 1, maxItems: 8, items: hash },
            renderVersion: hash,
          }),
          durationUs: us,
          videoDurationUs: us,
          videoFrames: int(1, 108000),
          sourceVideoFrames: int(1, 108000),
          spatialFrameCountBasis: { type: "string", const: "decoded_cfr_v1" },
          audioSamples: { type: "string", pattern: digits, minLength: 1, maxLength: 8 },
          width: even(2, 4096),
          height: even(2, 4096),
          frameRate: obj({ numerator: int(1, 60000), denominator: int(1, 1001) }),
          audioPresent: { type: "boolean" },
          producer: { type: "string", const: "ffmpeg-edit-v1" },
        },
        [
          "variant",
          "parameters",
          "durationUs",
          "width",
          "height",
          "frameRate",
          "audioPresent",
          "producer",
        ],
      ),
    }),
  }),
});
const deleteRangeCommand = obj({
  schemaVersion: { type: "integer", const: 1 },
  id,
  timelineId: id,
  type: { type: "string", const: "DeleteRange" },
  payload: obj({
    startUs: us,
    endUs: us,
    fragments: {
      type: "array",
      maxItems: 1000,
      items: obj({
        clipId: id,
        rightClipId: id,
        rightEffectIds: { type: "array", maxItems: 32, items: id },
      }),
    },
  }),
});
const proposalOutput = (name: ProposalToolName) => {
  const base = {
    schemaVersion: { type: "integer", const: 1 },
    kind: { type: "string", const: "timeline-proposal" },
    basisSha256: hash,
  };
  if (name !== "remove_ranges")
    return obj({
      ...base,
      commands: {
        type: "array",
        minItems: 1,
        maxItems: 1,
        items: command(name === "trim_video" ? "TrimClip" : "SplitClip"),
      },
    });
  const requested = { type: "array", maxItems: MAX_RANGE_REMOVALS, items: rangeWithSource };
  return obj({
    ...base,
    commands: {
      type: "array",
      minItems: 1,
      maxItems: MAX_RANGE_REMOVALS,
      items: deleteRangeCommand,
    },
    provenance: obj({
      assetId: id,
      wordEvidence: { type: "boolean" },
      removed: {
        type: "array",
        minItems: 1,
        maxItems: MAX_RANGE_REMOVALS,
        items: obj({ commandId: id, startUs: us, endUs: us, requested }),
      },
      skipped: requested,
    }),
  });
};
const proposalDescription = (name: ProposalToolName) =>
  name === "remove_ranges"
    ? "Propose ripple cuts that remove source-time ranges from one video clip on every track; no media is rendered. Ranges are half-open source microseconds inside the clip, labelled silence, filler, repetition or explicit. paddingUs is kept at each end of a silence. With sourceSha256 and analysisSha256, cuts snap to persisted transcript words. Ranges that would leave a clip shorter than minimumClipUs are reported as skipped."
    : `Propose a validated frame-snapped ${name} timeline command; no media is rendered.`;
function boundedSchema(value: Record<string, unknown>): JsonSchema {
  const copy = structuredClone(value);
  const visit = (node: Record<string, unknown>) => {
    if (node.type === "string" && node.maxLength === undefined) {
      if (typeof node.const === "string") node.maxLength = node.const.length;
      else if (Array.isArray(node.enum) && node.enum.every((v) => typeof v === "string"))
        node.maxLength = Math.max(...node.enum.map((v) => (v as string).length));
      else throw new ToolError("invalid_schema");
    }
    if (node.properties)
      for (const child of Object.values(node.properties as Record<string, Record<string, unknown>>))
        visit(child);
    if (node.items) visit(node.items as Record<string, unknown>);
  };
  visit(copy);
  return copy as JsonSchema;
}
/** Probing and decoding happen before an unsuitable source (no audio, digital silence) is
 * rejected, so that work is charged; encoding and upload are not. Policy value, not a meter. */
const VALIDATION_COST_DIVISOR = 10;
export function editingToolManifests(costMicros = 1000): readonly ToolManifest[] {
  if (!Number.isSafeInteger(costMicros) || costMicros < 0 || costMicros > 1000000)
    throw new ToolError("invalid_budget");
  return EDITING_TOOL_NAMES.map((name, index) => {
    const proposal = isProposal(name);
    return {
      schemaVersion: 1,
      id: `018fe277-6ec0-7000-8000-${String(218222000000 + index).padStart(12, "0")}`,
      name: `editing.${name.replaceAll("_", "-")}`,
      version: EDITING_TOOL_VERSION,
      description: proposal
        ? proposalDescription(name)
        : `Create new immutable media with ${name}; the original source is never overwritten.`,
      inputSchema: boundedSchema(inputs[name]),
      outputSchema: boundedSchema(proposal ? proposalOutput(name) : mediaOutput),
      permissions: proposal
        ? [
            "project.read",
            "timeline.propose",
            ...(name === "remove_ranges" ? (["asset.read", "analysis.read"] as const) : []),
          ]
        : ["project.read", "asset.read", "render.create"],
      capabilities: ["editing", ...(name === "normalize_audio" ? ["audio" as const] : [])],
      estimatedCostMicros: proposal ? 0 : costMicros,
      maximumCostMicros: proposal ? 0 : costMicros,
      ...(proposal || costMicros === 0
        ? {}
        : { validationCostMicros: Math.ceil(costMicros / VALIDATION_COST_DIVISOR) }),
      timeoutMs: proposal ? 10000 : 300000,
      mutating: proposal,
      validationRules: [],
    };
  });
}
/** Stable identities supplied by the execution lease; replay never generates random IDs. */
function fragmentId(executionId: string, label: string): string {
  const stamp = Number(BigInt("0x" + executionId.replaceAll("-", "").slice(0, 12)));
  return createUuidV7(
    stamp,
    createHash("sha256")
      .update(executionId + ":" + label)
      .digest()
      .subarray(0, 10),
  );
}
interface RemoveRangesInput {
  readonly clipId: string;
  readonly ranges: readonly {
    readonly startUs: string;
    readonly endUs: string;
    readonly source: RangeRemovalSource;
  }[];
  readonly paddingUs: string;
  readonly minimumClipUs: string;
  readonly sourceSha256?: string;
  readonly analysisSha256?: string;
}
const wireRange = (r: { startUs: bigint; endUs: bigint; source: RangeRemovalSource }) => ({
  startUs: String(r.startUs),
  endUs: String(r.endUs),
  source: r.source,
});
export class TimelineEditingTool implements ITool {
  constructor(
    private readonly name: ProposalToolName,
    private readonly authority: ToolAuthority,
    private readonly evidence?: CaptionEvidenceReader,
  ) {}
  start(raw: unknown, context: ToolContext) {
    const controller = new AbortController();
    const stop = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", stop, { once: true });
    if (context.signal.aborted) stop();
    const result = this.propose(raw, context, controller.signal).finally(() =>
      context.signal.removeEventListener("abort", stop),
    );
    const cancel = async () => {
      controller.abort();
      await result.catch(() => undefined);
    };
    return { result, cancel, forceStop: cancel };
  }
  private async propose(
    raw: unknown,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    const parameters = validateEditingParameters(this.name, raw),
      input = parameters as Record<string, string>;
    if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
    const t = await withAbort(
      this.authority.timeline(context.projectId, context.resource.id),
      signal,
    );
    if (t.projectId !== context.projectId || t.id !== context.resource.id)
      throw new ToolError("denied");
    const snapshot = t.toSnapshot(),
      clip = snapshot.tracks.flatMap((x) => x.clips).find((c) => c.id === input.clipId);
    if (!clip || clip.kind !== "video" || !clip.sourceId) throw new ToolError("invalid_input");
    await withAbort(
      this.authority.authorize({ ...context, resource: { kind: "asset", id: clip.sourceId } }, [
        "asset.read",
      ]),
      signal,
    );
    if (this.name === "remove_ranges")
      return this.removeRanges(
        parameters as unknown as RemoveRangesInput,
        t,
        clip,
        context,
        signal,
      );
    const r = frameRate(
      BigInt(snapshot.composition.frameRate.numerator),
      BigInt(snapshot.composition.frameRate.denominator),
    );
    const snap = (v: string) => snapToFrame(BigInt(v), r).toString();
    const cmd =
      this.name === "trim_video"
        ? TrimClip(context.executionId, t.id, {
            clipId: clip.id,
            startUs: snap(input.startUs!),
            endUs: snap(input.endUs!),
          })
        : SplitClip(context.executionId, t.id, {
            clipId: clip.id,
            atUs: snap(input.atUs!),
            rightClipId: fragmentId(context.executionId, "right"),
            rightEffectIds: clip.effects.map((e) => fragmentId(context.executionId, e.id)),
          });
    try {
      applyCommand(t, cmd);
    } catch {
      throw new ToolError("invalid_commands");
    }
    signal.throwIfAborted();
    return {
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(snapshot),
        commands: [cmd],
      },
      costMicros: 0,
    };
  }
  /** Word times come only from persisted, source-bound analysis, never from the caller. */
  private async words(
    input: RemoveRangesInput,
    assetId: string,
    durationUs: string,
    context: ToolContext,
    signal: AbortSignal,
  ) {
    if (input.sourceSha256 === undefined || input.analysisSha256 === undefined) return null;
    if (!this.evidence) throw new ToolError("invalid_subject");
    await withAbort(
      this.authority.authorize({ ...context, resource: { kind: "asset", id: assetId } }, [
        "project.read",
        "asset.read",
        "analysis.read",
      ]),
      signal,
    );
    const evidence = await withAbort(
      this.evidence.read(
        context.projectId,
        assetId,
        input.sourceSha256,
        input.analysisSha256,
        signal,
      ),
      signal,
    );
    if (evidence.durationUs !== durationUs) throw new ToolError("invalid_subject");
    return evidence.words.map((w) => ({ startUs: BigInt(w.startUs), endUs: BigInt(w.endUs) }));
  }
  private async removeRanges(
    input: RemoveRangesInput,
    timeline: Timeline,
    clip: ClipSnapshot,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    const assetId = clip.sourceId!,
      durationUs = String(timeline.sources.find((s) => s.id === assetId)!.durationUs),
      words = await this.words(input, assetId, durationUs, context, signal);
    let plan;
    try {
      plan = planRangeRemoval({
        clip: {
          inPointUs: BigInt(clip.inPoint),
          outPointUs: BigInt(clip.outPoint),
          timelineStartUs: BigInt(clip.timelineStartUs),
        },
        otherClips: timeline.tracks
          .filter((track) => ["video", "overlay", "audio"].includes(track.kind))
          .flatMap((track) => track.clips)
          .filter((c) => c.id !== clip.id)
          .map((c) => ({ startUs: c.timelineStartUs, endUs: c.timelineEndUs })),
        frameRate: timeline.composition.frameRate,
        ranges: input.ranges.map((r) => ({
          startUs: BigInt(r.startUs),
          endUs: BigInt(r.endUs),
          source: r.source,
        })),
        words,
        paddingUs: BigInt(input.paddingUs),
        minimumClipUs: BigInt(input.minimumClipUs),
      });
    } catch (error) {
      if (error instanceof DomainError) throw new ToolError("invalid_input");
      throw error;
    }
    const commands: EditCommand[] = [],
      removed: unknown[] = [];
    let current = timeline;
    // Last cut first: each window then stays valid in the caller's original coordinates.
    for (const [index, removal] of [...plan.removals.entries()].reverse()) {
      signal.throwIfAborted();
      const { startUs, endUs } = removal.timeline,
        stable = (label: string) => fragmentId(context.executionId, `remove:${index}:${label}`);
      try {
        const command = DeleteRange(stable("command"), timeline.id, {
          startUs: String(startUs),
          endUs: String(endUs),
          fragments: current.tracks
            .flatMap((track) => track.clips)
            .filter((c) => c.timelineStartUs < startUs && c.timelineEndUs > endUs)
            .map((c) => ({
              clipId: c.id,
              rightClipId: stable(c.id),
              rightEffectIds: c.effects.map((e) => stable(e.id)),
            })),
        });
        current = applyCommand(current, command).timeline;
        commands.push(command);
        removed.unshift({
          commandId: command.id,
          startUs: String(removal.source.startUs),
          endUs: String(removal.source.endUs),
          requested: removal.requested.map(wireRange),
        });
      } catch (error) {
        if (error instanceof DomainError) throw new ToolError("invalid_commands");
        throw error;
      }
    }
    return {
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(timeline.toSnapshot()),
        commands,
        provenance: {
          assetId,
          wordEvidence: words !== null,
          removed,
          skipped: plan.skipped.map(wireRange),
        },
      },
      costMicros: 0,
    };
  }
}
/** Composition root binds implementations; the registry/executor themselves remain unchanged. */
export function registerEditingTools(
  registry: ToolRegistry,
  authority: ToolAuthority,
  costMicros = 1000,
  evidence?: CaptionEvidenceReader,
) {
  for (const manifest of editingToolManifests(costMicros))
    registry.register(
      manifest,
      manifest.mutating
        ? {
            mode: "in-process",
            tool: new TimelineEditingTool(
              manifest.name.slice("editing.".length).replaceAll("-", "_") as ProposalToolName,
              authority,
              evidence,
            ),
          }
        : { mode: "remote", target: "render" },
    );
  return registry;
}
export function validateEditingParameters(
  name: EditingToolName,
  value: unknown,
): Record<string, unknown> {
  const registry = new ToolRegistry();
  const m = editingToolManifests().find((m) => m.name === `editing.${name.replaceAll("_", "-")}`);
  if (!m) throw new ToolError("unknown_tool");
  registry.register(m, { mode: "remote", target: "render" });
  const input = registry.validate(
    registry.lookup(`editing.${name.replaceAll("_", "-")}`, EDITING_TOOL_VERSION),
    "input",
    value,
  ) as Record<string, unknown>;
  if (name === "crop_video" || name === "resize_video") {
    if (
      (input.width as number) % 2 ||
      (input.height as number) % 2 ||
      (input.width as number) * (input.height as number) > 8294400 ||
      (name === "crop_video" && ((input.x as number) % 2 || (input.y as number) % 2))
    )
      throw new ToolError("invalid_input");
  }
  if (
    name === "change_speed" &&
    ((input.numerator as number) / (input.denominator as number) < 0.25 ||
      (input.numerator as number) / (input.denominator as number) > 4)
  )
    throw new ToolError("invalid_input");
  const ranges = new Map<string, { start: bigint; end: bigint }[]>();
  if (name === "concat_clips")
    for (const c of input.clips as { assetId: string; startUs: string; endUs: string }[]) {
      if (BigInt(c.startUs) >= BigInt(c.endUs) || BigInt(c.endUs) > 1800000000n)
        throw new ToolError("invalid_input");
      const start = BigInt(c.startUs),
        end = BigInt(c.endUs),
        previous = ranges.get(c.assetId) ?? [];
      if (previous.some((r) => r.start < end && start < r.end))
        throw new ToolError("invalid_input");
      previous.push({ start, end });
      ranges.set(c.assetId, previous);
    }
  if (name === "remove_ranges") {
    const { ranges, paddingUs, minimumClipUs, sourceSha256, analysisSha256 } =
      input as unknown as RemoveRangesInput;
    if (
      ranges.some((r) => BigInt(r.startUs) >= BigInt(r.endUs)) ||
      BigInt(paddingUs) > 1000000n ||
      BigInt(minimumClipUs) < 100000n ||
      BigInt(minimumClipUs) > 10000000n ||
      (sourceSha256 === undefined) !== (analysisSha256 === undefined)
    )
      throw new ToolError("invalid_input");
  }
  if (name === "trim_video" && BigInt(input.startUs as string) >= BigInt(input.endUs as string))
    throw new ToolError("invalid_input");
  return input;
}
