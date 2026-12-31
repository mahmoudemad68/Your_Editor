import { z } from "zod";
import {
  AgentRunV1Schema,
  AgentStepEventV1Schema,
  AgentAuditPageV1Schema,
  AgentExportV1Schema,
  agentCommandBase,
  agentEditCommands,
  agentRemoveRangesCommand,
  agentToolNameV1_1,
  agentToolReceiptV1Schema,
  agentToolVersionV1_1,
} from "./agent-run.js";
import {
  PlatformOutputSchema,
  platformPresetId,
  platformPresets,
  type PlatformPreset,
} from "./platform-presets.js";
import {
  RevisionChangeSchema,
  RevisionReadingSchema,
  RunRevisionSchema,
  revisionRefusalReason,
  revisionRefusalText,
  revisionTextSchema,
} from "./revision.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const tag = z.string().regex(/^[a-zA-Z0-9_.:/-]{1,100}$/);
export const PlanningStopSchema = z.enum([
  "PROVIDER_INVALID_RESPONSE",
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_OUTCOME_UNCONFIRMED",
  "PROVIDER_REFUSED",
  "PLAN_INVALID",
  "CAPABILITY_UNAVAILABLE",
  "ITERATION_BUDGET",
  "TOOL_BUDGET",
  "TOKEN_BUDGET",
  "COST_BUDGET",
  "RENDER_FAILED",
  "RENDER_UNCONFIRMED",
  "OUTPUT_INVALID",
  "ANALYSIS_UNAVAILABLE",
  /** The render did not finish inside its own budget (the run itself stops as DEADLINE_EXCEEDED). */
  "RENDER_BUDGET",
]);
export type PlanningStop = z.infer<typeof PlanningStopSchema>;
export const ProviderReceiptV1Schema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  provider: z.enum(["openai-compatible", "anthropic", "replay"]),
  modelId: tag,
  modelVersion: tag,
  profileSha256: hash,
  configurationVersion: tag,
  requestSha256: hash,
  transportProfileSha256: hash.nullable(),
  requestIdSha256: hash.nullable(),
  mode: z.enum(["chat", "tools", "structured", "vision"]),
  evidence: z.enum(["operator_declared_unqualified", "offline_http_fixture", "synthetic_replay"]),
  usage: z.strictObject({
    source: z.enum([
      "provider_reported",
      "offline_http_fixture",
      "synthetic_replay",
      "unavailable",
    ]),
    inputTokens: count.nullable(),
    outputTokens: count.nullable(),
    /** Parts of `inputTokens` that the provider read from or wrote to its cache. Only when it reports
     * some: this application asks for no caching. */
    cacheReadInputTokens: count.optional(),
    cacheWriteInputTokens: count.optional(),
    actualCostMicros: z.null(),
    tokenAccounting: z.enum([
      "provider_reported_total",
      "native_input_and_cache_sum",
      "synthetic_replay",
      "unavailable",
    ]),
  }),
  estimatedInputTokens: count,
  estimatedCostMicros: count.nullable(),
  pricingVersion: tag.nullable(),
  attempts: count.min(1).max(3),
  durationMs: count,
  deadlineAtMs: count,
});
/** What a short-form run asks before its plan exists (US-308): the first `reading` of the request, or
 * the one `warning` about the remembered style (US-409). A restarted run needs it, because the
 * failure of either looks the same in the ledger. */
const modelCallPurpose = z.enum(["reading", "warning"]);
export type ModelCallPurpose = z.infer<typeof modelCallPurpose>;
export const ModelAuditV1Schema = z.strictObject({
  callId: id,
  /** Stored with the intent. Missing on every other call and on calls from before this field. */
  purpose: modelCallPurpose.optional(),
  providerProfile: ProviderReceiptV1Schema.pick({
    provider: true,
    modelId: true,
    modelVersion: true,
    configurationVersion: true,
    profileSha256: true,
    evidence: true,
  }),
  ordinal: count.max(15),
  requestSha256: hash,
  contextSha256: hash,
  promptId: tag,
  promptVersion: tag,
  templateHash: hash,
  outcome: z.enum(["running", "succeeded", "failed", "unconfirmed"]),
  reservation: z.strictObject({ tokens: count, costMicros: count }),
  receipt: ProviderReceiptV1Schema.nullable(),
  failure: z
    .enum([
      "invalid_response",
      "refused",
      "truncated",
      "cancelled",
      "timeout",
      "rate_limited",
      "unavailable",
      "authentication",
      "transport_unknown",
      "budget_exceeded",
      "invalid_request",
      "unsupported_mode",
      "endpoint_denied",
    ])
    .nullable(),
  /** The usage in the receipt is above the reservation of this call, so its reply was not used and the
   * run has to stop. Stored with the result. Missing on every other call and on calls from before
   * this field, whose receipts are checked again on a restart. */
  budgetStop: z.enum(["TOKEN_BUDGET", "COST_BUDGET"]).optional(),
});
/** `broll` and `music` are what the creator asked for (US-413, US-414), and `audio` is the loudness of
 * the platform. */
const shortFormStage = z.enum([
  "highlights",
  "cleanup",
  "reframe",
  "captions",
  "broll",
  "music",
  "audio",
]);
export type ShortFormStage = z.infer<typeof shortFormStage>;
/** Reasons that are known when the plan is built. */
const plannedSkipReason = z.enum([
  "tool_unavailable",
  "not_granted",
  "not_requested",
  "no_safe_layout",
  "evidence_unavailable",
  "language_unsupported",
]);
/** US-308. A stage of a short-form run that did not happen, or, for the two limits, happened only
 * in part. The last four reasons are found while the run executes. */
export const SkippedStageSchema = z.strictObject({
  stage: shortFormStage,
  reason: z.enum([
    ...plannedSkipReason.options,
    "tool_rejected",
    "nothing_to_remove",
    "length_limit",
    "tool_limit",
  ]),
});
export type SkippedStage = z.infer<typeof SkippedStageSchema>;
/** Why a request cannot be met: a configured preset, durations and the cap of a short-form request,
 * or the reason code of a revision (US-415), never request text. This is what the ledger stores. */
export const RunRefusalSchema = z.discriminatedUnion("code", [
  z.strictObject({
    code: z.literal("platform_unsupported"),
    platform: z.null(),
    requestedDurationUs: z
      .string()
      .regex(/^[1-9][0-9]{0,9}$/)
      .nullable(),
    maximumDurationUs: z.null(),
  }),
  z.strictObject({
    code: z.literal("duration_above_cap"),
    platform: platformPresetId,
    requestedDurationUs: z.string().regex(/^[1-9][0-9]{0,9}$/),
    maximumDurationUs: z.string().regex(/^[1-9][0-9]{0,9}$/),
  }),
  /** A short-form run without `target`. The creator has to set the platform and the length in the fields
   * of the request. Both values are null. An older worker could store what it had read in the text. */
  z.strictObject({
    code: z.literal("target_required"),
    platform: platformPresetId.nullable(),
    requestedDurationUs: z
      .string()
      .regex(/^[1-9][0-9]{0,9}$/)
      .nullable(),
    maximumDurationUs: z.null(),
  }),
  z.strictObject({ code: z.literal("revision_refused"), reason: revisionRefusalReason }),
]);
export type RunRefusal = z.infer<typeof RunRefusalSchema>;
/** The refusal as problem details (RFC 9457). It is only known after the run has read the request, so
 * the run resource carries the problem and no status line can. */
export const RunProblemSchema = z.strictObject({
  type: z.string().regex(/^urn:editagent:problem:[a-z-]{1,64}$/),
  title: z.string().min(1).max(120),
  status: z.literal(422),
  detail: z.string().min(1).max(300),
  code: z.enum([
    "platform_unsupported",
    "duration_above_cap",
    "target_required",
    "revision_refused",
  ]),
  platform: platformPresetId.nullable(),
  requestedDurationUs: z.string().max(10).nullable(),
  maximumDurationUs: z.string().max(10).nullable(),
  /** Revisions only: the reason and the sentence for the creator. */
  reason: revisionRefusalReason.optional(),
  message: revisionTextSchema.optional(),
});
export type RunProblem = z.infer<typeof RunProblemSchema>;
const seconds = (us: string) => String(Number(us) / 1_000_000);
export function runProblem(
  refusal: RunRefusal,
  presets: readonly Pick<PlatformPreset, "id" | "names">[] = platformPresets,
): RunProblem {
  if (refusal.code === "revision_refused") {
    const message = revisionRefusalText(refusal.reason);
    return {
      type: "urn:editagent:problem:revision-refused",
      title: "Revision not applied",
      status: 422,
      detail: message.en,
      ...refusal,
      platform: null,
      requestedDurationUs: null,
      maximumDurationUs: null,
      message,
    };
  }
  if (refusal.code === "platform_unsupported")
    return {
      type: "urn:editagent:problem:platform-unsupported",
      title: "Unsupported platform",
      status: 422,
      detail: "The request does not name a supported platform.",
      ...refusal,
    };
  if (refusal.code === "target_required")
    return {
      type: "urn:editagent:problem:target-required",
      title: "Platform and length needed",
      status: 422,
      detail:
        "A short-form run needs targetPlatform and targetDurationUs. The text of the request sets neither.",
      ...refusal,
    };
  const name = presets.find((p) => p.id === refusal.platform)?.names[0] ?? refusal.platform;
  return {
    type: "urn:editagent:problem:duration-above-cap",
    title: "Duration above the platform limit",
    status: 422,
    detail: `The requested ${seconds(refusal.requestedDurationUs)} seconds is above the ${name} limit of ${seconds(refusal.maximumDurationUs)} seconds.`,
    ...refusal,
  };
}
export const AgentRunV1_1Schema = AgentRunV1Schema.extend({
  schemaVersion: z.literal("1.1.0"),
  runtime: z.strictObject({
    driver: z.literal("controlled-loop-v1"),
    /** `configured` is a run of the provider that the operator turned on. */
    planner: z.enum(["replay_only", "configured"]),
  }),
  planning: z.strictObject({
    schemaVersion: z.literal("1.0.0"),
    stopReason: PlanningStopSchema.nullable(),
    renderJobId: id.nullable(),
    toolAttempts: count.max(64),
    /** Short-form runs only, once the plan is stored. */
    skippedStages: z.array(SkippedStageSchema).max(7).optional(),
    /** Present when the run refused its request. */
    refusal: RunProblemSchema.optional(),
    /** Revisions only, once the change is saved. */
    revision: RunRevisionSchema.optional(),
  }),
});
export const AgentRunSchema = z.union([AgentRunV1Schema, AgentRunV1_1Schema]);
export const AgentStepEventV1_1Schema = AgentStepEventV1Schema.extend({
  schemaVersion: z.literal("1.1.0"),
  tool: agentToolReceiptV1Schema
    .extend({ name: agentToolNameV1_1, version: agentToolVersionV1_1 })
    .nullable(),
  kind: z.enum([
    "admitted",
    "transition",
    "tool_intent",
    "tool_result",
    "recovered",
    "model_intent",
    "model_result",
    "planning_feedback",
    "plan_committed",
    "render_intent",
    "render_result",
  ]),
  summary: z.enum([
    "RUN_ADMITTED",
    "STATE_CHANGED",
    "TOOL_STARTED",
    "TOOL_FINISHED",
    "CHECKPOINT_RESTORED",
    "MODEL_STARTED",
    "MODEL_FINISHED",
    "PLAN_REJECTED",
    "PLAN_COMMITTED",
    "RENDER_STARTED",
    "RENDER_FINISHED",
  ]),
  tokens: z.strictObject({ input: count.nullable(), output: count.nullable() }).nullable(),
  tokenMeasurement: z.enum([
    "not_applicable",
    "provider_reported",
    "offline_http_fixture",
    "synthetic_replay",
    "unavailable",
  ]),
  decision: z.enum(["runtime", "model", "tool_execution"]),
  model: ModelAuditV1Schema.nullable(),
  /** On `render_result`: how long the run waited for its render. */
  renderWaitMs: count.optional(),
});
export const AgentStepEventSchema = z.union([AgentStepEventV1Schema, AgentStepEventV1_1Schema]);
export const AgentAuditPageV1_1Schema = AgentAuditPageV1Schema.extend({
  schemaVersion: z.literal("1.1.0"),
  run: AgentRunV1_1Schema,
  events: z.array(AgentStepEventSchema).max(100),
});
const microseconds = z.string().regex(/^(0|[1-9][0-9]{0,9})$/);
/** US-307: a highlight step inserts its pieces and then removes the original material. */
const highlightCommands = [
  z.strictObject({
    ...agentCommandBase,
    type: z.literal("InsertClip"),
    payload: z.strictObject({
      clip: z.strictObject({
        id,
        trackId: id,
        kind: z.literal("video"),
        inPoint: microseconds,
        outPoint: microseconds,
        timelineStartUs: microseconds,
        sourceId: id,
        text: z.null(),
        componentId: z.null(),
        opacity: z.number().min(0).max(1),
        volumeDb: z.number().min(-60).max(12),
        effects: z
          .array(
            z.strictObject({
              id,
              clipId: id,
              kind: z.enum(["opacity", "gain"]),
              value: z.number().min(-60).max(12),
            }),
          )
          .max(10_000),
      }),
    }),
  }),
  z.strictObject({
    ...agentCommandBase,
    type: z.literal("DeleteRange"),
    payload: z.strictObject({
      startUs: microseconds,
      endUs: microseconds,
      fragments: z.array(z.never()).max(0),
    }),
  }),
] as const;
const sourceTime = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const pixel = z.number().min(0).max(16_384);
const sourceSide = z.number().int().min(2).max(16_384);
const reframeAspect = z.enum(["9:16", "1:1", "16:9"]);
const captionColor = z.string().regex(/^#[a-f0-9]{6}$/);
const whole = (minimum: number, maximum: number) => z.number().int().min(minimum).max(maximum);
const captionStyle = z.strictObject({
  color: captionColor,
  background: captionColor,
  highlight: captionColor,
  outline: captionColor,
  outlinePx: whole(0, 2),
  shadowPx: whole(0, 4),
  font: z.literal("DejaVu Sans"),
  fontSize: whole(8, 96),
  direction: z.enum(["auto", "ltr", "rtl"]),
  preset: z.enum(["vertical", "square", "landscape"]),
  marginPermille: whole(0, 100),
});
const reframePath = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  aspect: reframeAspect,
  source: z.strictObject({ width: sourceSide, height: sourceSide }).optional(),
  segments: z
    .array(
      z.strictObject({
        startUs: sourceTime,
        endUs: sourceTime,
        layout: z.enum(["track", "center", "blur"]),
        keyframes: z.array(z.strictObject({ atUs: sourceTime, x: pixel, y: pixel })).max(2000),
      }),
    )
    .min(1)
    .max(2000),
});
/** US-308: one reframe command in the shape of edit-command-v4, and one timed caption command. The
 * caption is edit-command-v2 without its blocks: an export holds no transcript, so it names the
 * pinned analysis that the words come from and the hash of the blocks that a replay has to build. */
const shortFormCommands = [
  z.strictObject({
    ...agentCommandBase,
    schemaVersion: z.literal(4),
    type: z.literal("ReframeTimeline"),
    payload: z.strictObject({
      aspect: reframeAspect,
      clips: z
        .array(
          z.strictObject({
            clipId: id,
            effectId: id,
            reframe: reframePath,
          }),
        )
        .min(1)
        .max(2048),
    }),
  }),
  z.strictObject({
    ...agentCommandBase,
    schemaVersion: z.literal(2),
    type: z.literal("AddTimedCaption"),
    payload: z.strictObject({
      caption: z.strictObject({
        schemaVersion: z.literal("1.0.0"),
        id,
        createdBy: id,
        assetId: id,
        sourceSha256: hash,
        sourceDurationUs: microseconds,
        evidence: z.strictObject({
          kind: z.enum(["media-analysis", "human-timed"]),
          documentSha256: hash,
          version: z.string().max(32),
        }),
        style: captionStyle,
        rules: z.strictObject({
          maxCharacters: whole(8, 42),
          maxLines: whole(1, 2),
          maxCharactersPerSecond: whole(8, 30),
          minDurationUs: microseconds,
        }),
        blocksSha256: hash,
      }),
    }),
  }),
] as const;
const gainDb = z.number().min(-60).max(12);
/** The regions of a mix say when somebody speaks, not what. */
const audioMix = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  voiceGainDb: gainDb,
  music: z
    .strictObject({
      trackId: id,
      gainDb,
      fadeInUs: microseconds,
      fadeOutUs: microseconds,
      ducking: z
        .strictObject({
          separationDb: z.number().min(12).max(40),
          attackUs: microseconds,
          releaseUs: microseconds,
          speech: z
            .array(
              z.strictObject({
                assetId: id,
                sourceSha256: hash,
                documentSha256: hash,
                regions: z
                  .array(z.strictObject({ startUs: microseconds, endUs: microseconds }))
                  .max(700),
              }),
            )
            .min(1)
            .max(16),
        })
        .nullable(),
    })
    .nullable(),
});
/** US-415: a caption style in the shape of edit-command-v2 and a mix in that of edit-command-v5. */
const revisionCommands = [
  z.strictObject({
    ...agentCommandBase,
    schemaVersion: z.literal(2),
    type: z.literal("UpdateCaptionStyle"),
    payload: z.strictObject({ captionId: id, style: captionStyle }),
  }),
  z.strictObject({
    ...agentCommandBase,
    schemaVersion: z.literal(5),
    type: z.literal("SetAudioMix"),
    payload: z.strictObject({
      mix: audioMix,
    }),
  }),
] as const;
/** US-414: a chosen bed in the shape of edit-command-v5. It names the track by its ID alone. */
const musicCommands = [
  z.strictObject({
    ...agentCommandBase,
    schemaVersion: z.literal(5),
    type: z.literal("AddMusic"),
    payload: z.strictObject({
      source: z.strictObject({ id, kind: z.literal("audio"), durationUs: microseconds }),
      clips: z
        .array(
          z.strictObject({
            clipId: id,
            inPoint: microseconds,
            outPoint: microseconds,
            timelineStartUs: microseconds,
          }),
        )
        .min(1)
        .max(128),
      mix: audioMix,
    }),
  }),
] as const;
/** US-413: B-roll in the shape of edit-command-v9. It names the footage by its ID alone. */
const brollCommands = [
  z.strictObject({
    ...agentCommandBase,
    schemaVersion: z.literal(9),
    type: z.literal("AddBroll"),
    payload: z.strictObject({
      broll: z.strictObject({
        schemaVersion: z.literal("1.0.0"),
        trackId: id,
        hookEndUs: microseconds,
      }),
      sources: z
        .array(z.strictObject({ id, kind: z.enum(["video", "image"]), durationUs: microseconds }))
        .min(1)
        .max(8),
      clips: z
        .array(
          z.strictObject({
            clipId: id,
            sourceId: id,
            inPoint: microseconds,
            outPoint: microseconds,
            timelineStartUs: microseconds,
            reframe: z.strictObject({ effectId: id, reframe: reframePath }).nullable(),
            zoom: z
              .strictObject({
                effectId: id,
                zoom: z.strictObject({
                  schemaVersion: z.literal("1.0.0"),
                  startUs: sourceTime,
                  endUs: sourceTime,
                  easeInUs: sourceTime,
                  easeOutUs: sourceTime,
                  easing: z.enum(["linear", "ease-in", "ease-out", "ease-in-out"]),
                  intensity: z.number().min(1.01).max(3),
                  window: z.strictObject({
                    x: whole(0, 1_000_000),
                    y: whole(0, 1_000_000),
                    size: whole(1, 1_000_000),
                  }),
                }),
              })
              .nullable(),
          }),
        )
        .min(1)
        .max(8),
    }),
  }),
] as const;
const receiptV1 = AgentExportV1Schema.shape.replay.shape.commands.element;
export const AgentExportV1_1Schema = AgentExportV1Schema.extend({
  schemaVersion: z.literal("1.1.0"),
  run: AgentRunV1_1Schema,
  events: z.array(AgentStepEventSchema).max(100),
  replay: AgentExportV1Schema.shape.replay.extend({
    commands: z
      .array(
        receiptV1.extend({
          commands: z
            .array(
              z.discriminatedUnion("type", [
                ...agentEditCommands,
                agentRemoveRangesCommand,
                ...highlightCommands,
                ...shortFormCommands,
                ...revisionCommands,
                ...musicCommands,
                ...brollCommands,
              ]),
            )
            .min(1)
            .max(100),
        }),
      )
      .max(64),
  }),
});
export const AgentAuditPageSchema = z.union([AgentAuditPageV1Schema, AgentAuditPageV1_1Schema]);
export const AgentExportSchema = z.union([AgentExportV1Schema, AgentExportV1_1Schema]);
/** Newest-first bounded run history of one project. No events, prompts or snapshots. */
export const AgentRunListV1Schema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  runs: z.array(AgentRunSchema).max(100),
  /** True when older runs exist beyond this bounded page. */
  hasMore: z.boolean(),
});
export const agentRunListOpenApiSchema = z.toJSONSchema(AgentRunListV1Schema, {
  target: "openapi-3.0",
});
export const agentRunCurrentOpenApiSchema = z.toJSONSchema(AgentRunSchema, {
  target: "openapi-3.0",
});
export const agentEventCurrentOpenApiSchema = z.toJSONSchema(AgentStepEventSchema, {
  target: "openapi-3.0",
});
export const agentAuditCurrentOpenApiSchema = z.toJSONSchema(AgentAuditPageSchema, {
  target: "openapi-3.0",
});
export const agentExportCurrentOpenApiSchema = z.toJSONSchema(AgentExportSchema, {
  target: "openapi-3.0",
});
export type ModelAuditV1 = z.infer<typeof ModelAuditV1Schema>;

const us = microseconds;
const planStep = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  tool: z.enum(["editing.trim-video", "editing.split-video"]),
  version: z.literal("1.0.0"),
  dependencies: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/)).max(8),
  clipId: id,
  startUs: us,
  endUs: us,
  atUs: us,
});
export const EditPlanV1Schema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  projectId: id,
  timelineId: id,
  sourceSha256: hash,
  coordinateSystem: z.literal("original_timeline_microseconds"),
  goals: z.array(z.string().min(1).max(120)).min(1).max(8),
  targetDurationUs: us,
  selectedMedia: z.array(id).min(1).max(16),
  segments: z
    .array(z.strictObject({ assetId: id, startUs: us, endUs: us }))
    .min(1)
    .max(32),
  steps: z.array(planStep).min(1).max(8),
  provenance: z.strictObject({
    contextSha256: hash,
    promptId: tag,
    promptVersion: tag,
    templateHash: hash,
    dataAuthority: z.literal("untrusted_model_proposal"),
  }),
  stopCriteria: z.strictObject({
    afterSteps: z.number().int().min(1).max(8),
    render: z.literal(true),
    validateOutput: z.literal(true),
  }),
});
export type EditPlanV1 = z.infer<typeof EditPlanV1Schema>;
/** US-307. The plan names the one clip and the requested duration. It has no time fields: the
 * tool derives every cut from the persisted transcript. */
export const EditPlanV1_1Schema = z.strictObject({
  schemaVersion: z.literal("1.1.0"),
  projectId: id,
  timelineId: id,
  sourceSha256: hash,
  goals: z.array(z.string().min(1).max(120)).min(1).max(8),
  targetDurationUs: us,
  selectedMedia: z.array(id).length(1),
  steps: z
    .array(
      z.strictObject({
        id: planStep.shape.id,
        tool: z.literal("editing.select-highlights"),
        version: z.literal("1.0.0"),
        clipId: id,
      }),
    )
    .length(1),
  provenance: EditPlanV1Schema.shape.provenance,
  stopCriteria: z.strictObject({
    afterSteps: z.literal(1),
    render: z.literal(true),
    validateOutput: z.literal(true),
  }),
});
export type EditPlanV1_1 = z.infer<typeof EditPlanV1_1Schema>;
/** Ranges are source-media microseconds. Every source label parses, so a silence proposal gets
 * its own refusal instead of a generic invalid plan. Hashes and padding are not the model's. */
const removeRangesStep = z.strictObject({
  id: planStep.shape.id,
  tool: z.literal("editing.remove-ranges"),
  version: z.literal("1.0.0"),
  dependencies: planStep.shape.dependencies,
  clipId: id,
  ranges: z
    .array(
      z.strictObject({
        startUs: us,
        endUs: us,
        source: z.enum(["silence", "filler", "repetition", "explicit"]),
      }),
    )
    .min(1)
    .max(100),
  minimumClipUs: us,
});
/** Used only by runs with the remove_ranges capability; other timed runs keep 1.0.0. */
export const EditPlanV1_2Schema = EditPlanV1Schema.extend({
  schemaVersion: z.literal("1.2.0"),
  steps: z
    .array(z.union([planStep, removeRangesStep]))
    .min(1)
    .max(8),
});
export type EditPlanV1_2 = z.infer<typeof EditPlanV1_2Schema>;
/** US-308. What the model may choose for a short-form request: two closed style choices. */
const shortFormStyle = {
  captions: z.boolean(),
  /** `fill` crops the picture to the frame. `fit` shows all of it over a blurred copy. */
  framing: z.enum(["fill", "fit"]),
};
/** What the model may say about a short-form request. The creator has set the platform and the length,
 * so a reading repeats them and has room for no others. It has no field for text, a time, a tool or a
 * setting. */
export const shortFormReadingSchema = (target: RunTarget) =>
  z.strictObject({
    platform: z.enum([target.platform]).describe("The creator set this value."),
    durationSeconds: z
      .literal(Number(target.durationUs) / 1_000_000)
      .describe("The creator set this value."),
    ...shortFormStyle,
  });
export type ShortFormReading = z.infer<ReturnType<typeof shortFormReadingSchema>>;
/** The same closed shape for a provider. The runtime parse stays mandatory. */
export const shortFormReadingJsonSchema = (target: RunTarget) =>
  z.toJSONSchema(shortFormReadingSchema(target));
/** Why the reading after a warning gives no plan. Only the first reason is given today: a reading that
 * leaves the target is an invalid reply. The others are in plans from before the target was required,
 * and those still have to parse. */
const warningRejection = z.enum([
  "reply_invalid",
  "platform_unsupported",
  "duration_above_cap",
  "invalid_target",
  "source_too_long",
  "source_too_short",
  "request_conflict",
]);
export type WarningRejection = z.infer<typeof warningRejection>;
const shortFormStep = <S extends ShortFormStage, T extends string>(stage: S, tool: T) =>
  z.strictObject({ id: z.literal(stage), tool: z.literal(tool), version: z.literal("1.0.0") });
/** US-308. Trusted code builds this plan from the checked reading and the chosen preset, so the
 * steps carry no arguments. Every stage is either a step or listed in `skipped` with a reason, except
 * `broll` and `music`: a run whose creator asked for none does not mention them.
 * Version 1.2.0 is the range removal plan of a timed run (US-309). */
export const EditPlanV1_3Schema = z.strictObject({
  schemaVersion: z.literal("1.3.0"),
  projectId: id,
  timelineId: id,
  sourceSha256: hash,
  clipId: id,
  constraints: z.strictObject({
    platform: platformPresetId,
    /** Null only in a plan from before the target was required. No run uses such a plan again. */
    durationSeconds: z.number().int().min(1).max(3600).nullable(),
    ...shortFormStyle,
  }),
  output: PlatformOutputSchema,
  targetDurationUs: us,
  selectedMedia: z.array(id).length(1),
  steps: z
    .array(
      z.discriminatedUnion("tool", [
        shortFormStep("highlights", "editing.select-highlights"),
        shortFormStep("cleanup", "editing.remove-ranges"),
        shortFormStep("reframe", "editing.reframe-video"),
        shortFormStep("captions", "editing.add-caption"),
        shortFormStep("broll", "editing.insert-broll"),
        shortFormStep("music", "editing.select-music"),
      ]),
    )
    .min(2)
    .max(8),
  skipped: z
    .array(
      z.strictObject({
        stage: shortFormStage,
        reason: plannedSkipReason,
      }),
    )
    .max(7),
  /** US-409. Only when the model was warned that its first reading leaves the remembered style. The
   * calls are ordinals of the ledger. `rejected` says why the second reading was left out, and it is
   * null when the plan follows from that one. */
  warning: z
    .strictObject({
      call: count.max(15),
      selectedCall: count.max(15),
      rejected: warningRejection.nullable(),
    })
    .refine((w) => (w.rejected === null) === (w.selectedCall === w.call))
    .optional(),
  provenance: EditPlanV1Schema.shape.provenance,
  stopCriteria: EditPlanV1Schema.shape.stopCriteria,
});
export type EditPlanV1_3 = z.infer<typeof EditPlanV1_3Schema>;
/** US-415. Trusted code builds this plan from the checked reading, the current timeline and the
 * pinned transcript. It is always one step, because one step is one version and one undo. `input` is
 * the complete tool input and `change` is what the creator reads about it. */
export const EditPlanV1_4Schema = z.strictObject({
  schemaVersion: z.literal("1.4.0"),
  projectId: id,
  timelineId: id,
  sourceSha256: hash,
  reading: RevisionReadingSchema,
  change: RevisionChangeSchema,
  steps: z
    .array(
      z.discriminatedUnion("tool", [
        z.strictObject({
          id: z.literal("revise"),
          tool: z.literal("editing.remove-ranges"),
          version: z.literal("1.0.0"),
          input: z.strictObject({
            clipId: id,
            ranges: z
              .array(z.strictObject({ startUs: us, endUs: us, source: z.literal("explicit") }))
              .min(1)
              .max(100),
            paddingUs: z.literal("0"),
            minimumClipUs: us,
            /** Both or none: with them the cut ends between two words. */
            sourceSha256: hash.optional(),
            analysisSha256: hash.optional(),
          }),
        }),
        z.strictObject({
          id: z.literal("revise"),
          tool: z.literal("editing.split-video"),
          version: z.literal("1.0.0"),
          input: z.strictObject({ clipId: id, atUs: us }),
        }),
        z.strictObject({
          id: z.literal("revise"),
          tool: z.literal("editing.update-caption-style"),
          version: z.literal("1.0.0"),
          input: z.strictObject({ captionId: id, style: captionStyle }),
        }),
        z.strictObject({
          id: z.literal("revise"),
          tool: z.literal("editing.mix-audio"),
          version: z.literal("2.0.0"),
          input: z.strictObject({
            voiceGainDb: gainDb,
            musicGainDb: gainDb,
            fadeInUs: us,
            fadeOutUs: us,
            separationDb: z.number().min(12).max(40),
            attackUs: us,
            releaseUs: us,
            speech: z
              .array(z.strictObject({ assetId: id, sourceSha256: hash, analysisSha256: hash }))
              .max(16),
          }),
        }),
      ]),
    )
    .length(1),
  provenance: EditPlanV1Schema.shape.provenance,
  stopCriteria: EditPlanV1_1Schema.shape.stopCriteria,
});
export type EditPlanV1_4 = z.infer<typeof EditPlanV1_4Schema>;
export const EditPlanSchema = z.discriminatedUnion("schemaVersion", [
  EditPlanV1Schema,
  EditPlanV1_1Schema,
  EditPlanV1_2Schema,
  EditPlanV1_3Schema,
  EditPlanV1_4Schema,
]);
export type EditPlan = z.infer<typeof EditPlanSchema>;
export const highlightPlanJsonSchema = z.toJSONSchema(EditPlanV1_1Schema);
// Provider JSON schema uses the same closed Zod schema; runtime parse remains
// mandatory even for providers advertising constrained output.
export const editPlanJsonSchema = z.toJSONSchema(EditPlanV1Schema);
export const editPlanV1_2JsonSchema = z.toJSONSchema(EditPlanV1_2Schema);
export const LoopConfigurationV1Schema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  /** Written by the admission of a server whose planner is configured, and by nothing else. */
  planner: z.literal("configured").optional(),
  creator: z.strictObject({
    request: z.string().min(1).max(4096),
    preferences: z.string().max(4096),
    creativity: z.enum(["conservative", "balanced", "creative"]),
  }),
  requiredCapabilities: z
    .array(z.enum(["trim", "split", "render", "captions", "remove_silences", "remove_ranges"]))
    .min(1)
    .max(6),
  analysisRequirement: z.enum(["none", "transcript"]),
  limits: z.strictObject({
    maxIterations: z.number().int().min(1).max(8),
    maxTools: z.number().int().min(1).max(8),
    reservedTokens: count.min(1024).max(2_000_000),
    reservedCostMicros: count.max(1_000_000),
    maxOutputTokens: count.min(128).max(4096),
  }),
});
export type LoopConfigurationV1 = z.infer<typeof LoopConfigurationV1Schema>;
/** US-307. One plan call and at least one scoring call are needed; the rest are for repairs. */
export const LoopConfigurationV1_1Schema = LoopConfigurationV1Schema.extend({
  schemaVersion: z.literal("1.1.0"),
  requiredCapabilities: z
    .array(z.enum(["highlights", "render"]))
    .min(1)
    .max(2)
    .refine((c) => c.includes("highlights")),
  analysisRequirement: z.literal("transcript"),
  highlights: z.strictObject({ targetDurationUs: us, audience: z.string().max(256) }),
  limits: LoopConfigurationV1Schema.shape.limits.extend({
    maxIterations: z.number().int().min(3).max(8),
    maxOutputTokens: count.min(1024).max(4096),
  }),
});
export type LoopConfigurationV1_1 = z.infer<typeof LoopConfigurationV1_1Schema>;
/** The moods of the background music that a creator can choose (US-414). The domain has the same list
 * for the choice of the track, and a test compares the two. */
export const musicMoods = [
  "calm",
  "confident",
  "corporate",
  "curious",
  "dark",
  "dreamy",
  "driving",
  "energetic",
  "epic",
  "focused",
  "friendly",
  "gentle",
  "happy",
  "hopeful",
  "peaceful",
  "relaxed",
  "serious",
  "tense",
  "uplifting",
  "warm",
] as const;
export type RunMusicMood = (typeof musicMoods)[number];
/** The platform and the length that the creator set in fields of the run request. Whole seconds in the
 * integer microseconds of ADR-008, up to the hour that a reading can name. Without a mood the video
 * gets no music, and without `broll` no B-roll. `false` is not a value, so one request has one form. */
export const RunTargetSchema = z.strictObject({
  platform: platformPresetId,
  durationUs: z
    .string()
    .regex(/^[1-9][0-9]{0,3}000000$/)
    .refine((us) => Number(us) <= 3_600_000_000),
  musicMood: z.enum(musicMoods).optional(),
  broll: z.literal(true).optional(),
});
export type RunTarget = z.infer<typeof RunTargetSchema>;
/** US-308. The style comes from the creator's request. The platform and the length come from `target`
 * alone, which only the admission of the run adds. It is optional here because a stored configuration
 * can lack it. The loop refuses such a run with `target_required`.
 * `timed_captions` is separate from the `captions` of 1.0.0, which grants nothing.
 * `music` comes with the mood of the target and from nowhere else (US-414), and `broll` with its field
 * (US-413).
 * `creative_memory` lets the run record its style for later runs (US-409). Reading needs no grant. */
export const LoopConfigurationV1_3Schema = LoopConfigurationV1Schema.extend({
  schemaVersion: z.literal("1.3.0"),
  requiredCapabilities: z
    .array(
      z.enum([
        "highlights",
        "remove_ranges",
        "reframe",
        "timed_captions",
        "creative_memory",
        "music",
        "broll",
        "render",
      ]),
    )
    .min(1)
    .max(8)
    .refine((c) => c.includes("highlights") && c.includes("reframe")),
  analysisRequirement: z.literal("transcript"),
  shortForm: z.strictObject({ audience: z.string().max(256), target: RunTargetSchema.optional() }),
  limits: LoopConfigurationV1_1Schema.shape.limits.extend({
    maxTools: z.number().int().min(3).max(8),
  }),
});
export type LoopConfigurationV1_3 = z.infer<typeof LoopConfigurationV1_3Schema>;
/** The request of a revision. A line break or a tab is fine; no other control character is, and half
 * of a surrogate pair cannot be stored. */
export const revisionRequestSchema = z.strictObject({
  request: z
    .string()
    .min(1)
    .max(1000)
    .regex(/^(?:[\t\n\r]|[^\p{Cc}\p{Cs}])*$/u)
    .refine((text) => text.trim() !== ""),
  creativity: LoopConfigurationV1Schema.shape.creator.shape.creativity,
});
export type RevisionRequest = z.infer<typeof revisionRequestSchema>;
/** US-415. One change to the current edit, so one tool call. */
export const LoopConfigurationV1_4Schema = LoopConfigurationV1Schema.extend({
  schemaVersion: z.literal("1.4.0"),
  creator: LoopConfigurationV1Schema.shape.creator.extend(revisionRequestSchema.shape),
  requiredCapabilities: z
    .array(z.enum(["remove_ranges", "split", "caption_style", "audio_mix", "render"]))
    .min(1)
    .max(5),
  analysisRequirement: z.literal("none"),
  limits: LoopConfigurationV1Schema.shape.limits.extend({ maxTools: z.literal(1) }),
});
export type LoopConfigurationV1_4 = z.infer<typeof LoopConfigurationV1_4Schema>;
export const LoopConfigurationSchema = z.discriminatedUnion("schemaVersion", [
  LoopConfigurationV1Schema,
  LoopConfigurationV1_1Schema,
  LoopConfigurationV1_3Schema,
  LoopConfigurationV1_4Schema,
]);
export type LoopConfiguration = z.infer<typeof LoopConfigurationSchema>;
const points = z.number().int().min(0).max(100);
/** One scoring reply. The model rates units by number. It has no field for a time, a duration, an
 * order or a tool. The rationale is audit text: no control or direction-override characters. */
export const HighlightScoresV1Schema = z.strictObject({
  scores: z
    .array(
      z.strictObject({
        unit: z.number().int().min(0).max(239),
        relevance: points,
        clarity: points,
        hook: points,
        rationale: z
          .string()
          .min(1)
          .max(160)
          .regex(/^[^\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+$/u),
      }),
    )
    .min(1)
    .max(64),
});
export type HighlightScoresV1 = z.infer<typeof HighlightScoresV1Schema>;
export const highlightScoresJsonSchema = z.toJSONSchema(HighlightScoresV1Schema);
export const RenderValidationV1Schema = z.strictObject({
  schemaVersion: z.literal("1.0.0"),
  jobId: id,
  artifactSha256: hash,
  inputSha256: hash,
  timelineSha256: hash,
  renderVersion: hash,
  durationUs: us,
  videoFrames: count.min(1),
  audioPresent: z.boolean(),
  videoCodec: z.literal("h264"),
  audioCodec: z.literal("aac").nullable(),
  width: count.min(2).max(4096),
  height: count.min(2).max(4096),
  frameRate: z.strictObject({
    numerator: z.string().regex(/^[1-9][0-9]{0,5}$/),
    denominator: z.string().regex(/^[1-9][0-9]{0,3}$/),
  }),
  validation: z.literal("render_worker_ffprobe_v1"),
});
export type RenderValidationV1 = z.infer<typeof RenderValidationV1Schema>;
export const renderValidationOpenApiSchema = z.toJSONSchema(RenderValidationV1Schema, {
  target: "openapi-3.0",
});
