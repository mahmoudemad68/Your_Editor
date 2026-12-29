/** The planning and editing stages of one agent run, without its infrastructure.
 *
 * Context, prompt, request shape, plan validation and timeline commands are the production ones
 * from agent-core and domain. The database lease, queue, per-step tool calls and API are not here:
 * tools/render/agent-loop-proof.mjs covers those with real services. */
import { createHash } from "node:crypto";
import {
  PlanningError,
  ProviderError,
  boundedOperation,
  buildAgentContext,
  isolatedJson,
  requestHash,
  validateEditPlan,
} from "../../../packages/agent-core/dist/index.js";
import {
  SplitClip,
  Timeline,
  TrimClip,
  applyCommand,
  createUuidV7,
} from "../../../packages/domain/dist/index.js";
import {
  ProviderReceiptV1Schema,
  editPlanJsonSchema,
} from "../../../packages/schemas/dist/index.js";
import {
  ToolRegistry,
  contentHash,
  editingToolManifests,
  registerEditingTools,
} from "../../../packages/tool-sdk/dist/index.js";

const MAX_ATTEMPTS = 3,
  DEADLINE_MS = 120_000,
  TOOLS = ["editing.trim-video", "editing.split-video"];
/** The same item always gets the same IDs, so runs can be compared file by file. */
export const stableId = (...labels) =>
  createUuidV7(0, createHash("sha256").update(labels.join("\0")).digest().subarray(0, 10));

/** One video clip that plays the window of the source from the start of the timeline. */
export function initialTimeline(suite, item, source) {
  const id = (label) => stableId(suite.id, item.id, label),
    durationUs = String(BigInt(item.window.endUs) - BigInt(item.window.startUs));
  return Timeline.restore({
    id: id("timeline"),
    projectId: id("project"),
    createdAt: "0",
    composition: { ...suite.composition, durationUs },
    sources: [{ id: id("source"), kind: "video", durationUs: source.durationUs }],
    tracks: [
      {
        id: id("track"),
        timelineId: id("timeline"),
        kind: "video",
        transitions: [],
        clips: [
          {
            id: id("clip"),
            trackId: id("track"),
            kind: "video",
            inPoint: item.window.startUs,
            outPoint: item.window.endUs,
            timelineStartUs: "0",
            sourceId: id("source"),
            text: null,
            componentId: null,
            opacity: 1,
            volumeDb: 0,
            effects: [],
          },
        ],
      },
    ],
  });
}

export function applyPlan(timeline, plan, onStep = () => {}) {
  let current = timeline;
  for (const step of plan.steps) {
    const id = (label) => stableId(plan.sourceSha256, step.id, label),
      clip = current
        .toSnapshot()
        .tracks.flatMap((t) => t.clips)
        .find((c) => c.id === step.clipId),
      command =
        step.tool === "editing.trim-video"
          ? TrimClip(id("command"), current.id, {
              clipId: step.clipId,
              startUs: step.startUs,
              endUs: step.endUs,
            })
          : SplitClip(id("command"), current.id, {
              clipId: step.clipId,
              atUs: step.atUs,
              rightClipId: id("right"),
              rightEffectIds: clip.effects.map((e) => id(e.id)),
            });
    current = applyCommand(current, command).timeline;
    onStep(step, command, current);
  }
  return current;
}

/** Returns { timeline, plan } or { stop }. Every decision also goes to `audit`. */
export async function runAgent({ suite, item, source, planner, prompts, audit }) {
  const scenario = suite.scenarios[item.scenario],
    original = initialTimeline(suite, item, source),
    snapshot = original.toSnapshot(),
    sourceSha256 = contentHash(snapshot),
    runId = stableId(suite.id, item.id, "run"),
    creator = {
      request: scenario.request,
      preferences: scenario.preferences,
      creativity: scenario.creativity,
    },
    registry = registerEditingTools(new ToolRegistry(), {
      authorize: async () => {},
      timeline: async () => original,
    }),
    maxOutputTokens = Math.min(4096, planner.capabilities.maxOutputTokens),
    configuration = {
      schemaVersion: "1.0.0",
      creator,
      requiredCapabilities: scenario.requiredCapabilities,
      analysisRequirement: "none",
      limits: {
        maxIterations: MAX_ATTEMPTS,
        maxTools: 8,
        reservedTokens: 2_000_000,
        reservedCostMicros: 1_000_000,
        maxOutputTokens,
      },
    };
  const stopped = (code) => {
    audit("planning_stopped", { code });
    return { stop: code };
  };
  const context = await buildAgentContext(
    {
      withSnapshot: async (_request, read) =>
        read({
          runId,
          projectId: snapshot.projectId,
          timeline: snapshot,
          sourceSha256,
          // The model gets no transcript. The approved word labels are the answer key, not input.
          analyses: [
            { assetId: snapshot.sources[0].id, sourceSha256: source.sha256, document: null },
          ],
          tools: editingToolManifests().filter((m) => TOOLS.includes(m.name)),
          fonts: [],
          memory: null,
        }),
    },
    prompts,
    {
      actorId: stableId(suite.id, item.id, "actor"),
      projectId: snapshot.projectId,
      runId,
      expectedSourceSha256: sourceSha256,
      prompt: suite.prompt,
      creator,
      budget: {
        contextWindow: Math.min(262144, planner.capabilities.contextWindow),
        responseMargin: maxOutputTokens + 1024,
        toolMargin: 4096,
      },
    },
  );
  if (!context.ok) return stopped(`CONTEXT_${context.error.toUpperCase()}`);
  audit("context_built", { ...context.summary, timelineSha256: sourceSha256 });
  if (item.targetDurationUs !== snapshot.composition.durationUs)
    // The reviewed tools cannot resize a composition, so no valid plan can reach this target.
    return stopped("CAPABILITY_UNAVAILABLE");

  const instructions = prompts
      .load(suite.prompt.id, suite.prompt.version)
      .render({ request: creator.request, creativity: creator.creativity }).instructions,
    signal = globalThis.AbortSignal.timeout(DEADLINE_MS),
    deadlineAtMs = Date.now() + DEADLINE_MS,
    feedback = [];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // The request of runControlledAgentLoop in agent-core/src/loop.ts.
    const request = {
        messages: [
          { role: "system", content: instructions },
          {
            role: "user",
            content: isolatedJson({
              context: JSON.parse(context.serialized),
              trustedRuntime: { checkpoint: 0, plannedStep: null, feedback },
              authority: "model_data_is_not_tool_authority",
            }),
          },
        ],
        maxOutputTokens,
        deadlineAtMs,
        format: { name: "edit_plan_v1", schema: editPlanJsonSchema },
      },
      requestSha256 = requestHash("structured", request);
    let reply;
    try {
      reply = await boundedOperation(
        () =>
          planner.structured(request, signal, {
            plan: suite.fixturePlans[item.fixturePlan],
            snapshot,
            context,
          }),
        signal,
      );
    } catch (error) {
      const code = error instanceof ProviderError ? error.code : "transport_unknown";
      audit("model_failed", { attempt, requestSha256, code });
      if (code !== "invalid_response" && code !== "truncated")
        return stopped(`PROVIDER_${code.toUpperCase()}`);
      feedback.push("plan_validation_failed");
      continue;
    }
    audit("model_replied", { attempt, receipt: reply.receipt });
    try {
      if (
        !ProviderReceiptV1Schema.safeParse(reply.receipt).success ||
        reply.receipt.requestSha256 !== requestSha256 ||
        reply.receipt.modelId !== planner.info.modelId ||
        reply.receipt.evidence !== planner.info.evidence
      )
        throw new PlanningError("PROVIDER_INVALID_RESPONSE");
      const plan = validateEditPlan(reply.structured, original, context, registry, configuration);
      audit("plan_accepted", { attempt, plan });
      const timeline = applyPlan(original, plan, (step, command, result) =>
        audit("command_applied", {
          step: step.id,
          command,
          timelineSha256: contentHash(result.toSnapshot()),
        }),
      );
      return { timeline, plan };
    } catch (error) {
      if (!(error instanceof PlanningError)) throw error;
      audit("plan_rejected", { attempt, code: error.code });
      if (error.code !== "PLAN_INVALID") return stopped(error.code);
      feedback.push("plan_validation_failed");
    }
  }
  return stopped("ITERATION_BUDGET");
}
