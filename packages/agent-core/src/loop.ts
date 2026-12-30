import {
  contentHash,
  RunToolGuard,
  ToolError,
  captionRules,
  levelAllowsTool,
  withAbort,
  type ToolExecutor,
  type ToolRegistry,
  type ToolCall,
  type ToolAuthority,
  type ToolRejection,
  type MemoryDeviation,
  MEMORY_TOOL,
  type CaptionEvidenceReader,
} from "@editagent/tool-sdk";
import { hasVisibleText } from "@editagent/domain";
import { withSpan } from "@editagent/shared";
import {
  editPlanJsonSchema,
  editPlanV1_2JsonSchema,
  highlightPlanJsonSchema,
  platformPresets,
  ProviderReceiptV1Schema,
  type EditPlan,
  type EditPlanV1_3,
  type LoopConfigurationV1_4,
  type ModelAuditV1,
  type ModelCallPurpose,
  type PlatformPreset,
  type RevisionReading,
  type ShortFormReading,
  type ShortFormStage,
  type SkippedStage,
  type WarningRejection,
} from "@editagent/schemas";
import { AGENT_RENDER_BUDGET_MS, AgentError, checkedRenderBudget } from "./contracts.js";
import { PostgresAgentRuns, newAgentId } from "./postgres.js";
import {
  buildAgentContext,
  hasCurrentSanitation,
  hasTarget,
  type AgentContextSource,
  type ContextRequest,
} from "./context.js";
import { creativityPrompt, packagedPrompts, isolatedJson, type PromptRegistry } from "./prompts.js";
import { executeAgentTool, recordStyleDecision } from "./runtime.js";
import { runToolGrant } from "./run-grant.js";
import {
  decideHighlights,
  highlightScoreRequest,
  highlightToolInput,
  pinnedAnalysis,
  isHighlightRun,
  prepareHighlights,
  validateHighlightPlan,
  validateHighlightScores,
  type HighlightDecision,
  type HighlightRequest,
  type HighlightRun,
  type HighlightRunRefusal,
} from "./highlights.js";
import {
  SHORT_FORM_PROMPT,
  isShortFormRun,
  planShortForm,
  resumeShortForm,
  shortFormClip,
  shortFormHighlights,
  shortFormReadingRequest,
  shortFormRefusal,
  shortFormStepInput,
  shortFormWarnings,
  validateShortFormReading,
  validateShortFormResult,
  ShortFormRefused,
  nextShortFormStep,
  shortFormCaptions,
  shortFormDecisions,
  type ShortFormRefusal,
  type ShortFormSkip,
} from "./short-form.js";
import {
  contradictsIntent,
  introducedBySecond,
  shortFormIntent,
  targetIntent,
  type ShortFormIntent,
} from "./short-form-intent.js";
import {
  REVISION_PROMPT,
  RevisionRefused,
  isRevisionRun,
  pictureClips,
  planRevision,
  resumeRevision,
  revisionReadingRequest,
  validateRevisionReading,
  type RevisionFacts,
  type RevisionRefusal,
  type RevisionTranscript,
} from "./revision.js";
import { proposeCleanup, type CleanupProposal } from "./cleanup.js";
import type { PinnedTranscript } from "./export-commands.js";
import { boundTarget } from "./run-target.js";
import { budgetStopOf, isRepairable } from "./model-calls.js";
import {
  ProviderError,
  estimatePrice,
  estimateRequest,
  requestHash,
  type IStructuredOutputModel,
  type IToolCallingModel,
  type ModelReply,
  type ModelRequest,
  type ProviderReceipt,
} from "./provider.js";
import {
  PlanningError,
  SilenceRemovalRefused,
  protocolToolName,
  stepInput,
  validateEditPlan,
  validateRenderProof,
  type AgentRenderPort,
  type ContextFacts,
  type TimedStep,
} from "./planning.js";
import { createHash } from "node:crypto";

export interface ControlledLoopDependencies {
  runs: PostgresAgentRuns;
  source: AgentContextSource;
  registry: ToolRegistry;
  authority: ToolAuthority;
  executor: ToolExecutor;
  model: IStructuredOutputModel & IToolCallingModel;
  render: AgentRenderPort;
  prompts?: PromptRegistry;
  /** Receives identities and a code only, never arguments. */
  onToolRejected?: (rejection: ToolRejection) => void;
  /** Transcript words for highlight runs. Without it such a run stops before a model call. */
  evidence?: CaptionEvidenceReader;
  /** Why a requested highlight duration is impossible. A code and durations only. */
  onHighlightRefused?: (refusal: HighlightRunRefusal) => void;
  /** Platform presets of short-form runs. The packaged configuration unless a test replaces it. */
  presets?: readonly PlatformPreset[];
  /** Why a short-form request cannot be met, with the cap that it exceeds. */
  onShortFormRefused?: (refusal: ShortFormRefusal) => void;
  /** Each stage that a short-form run leaves out, with the reason. The run view holds them too. */
  onStageSkipped?: (skip: ShortFormSkip) => void;
  /** Why a revision was refused (US-415). A code only. */
  onRevisionRefused?: (refusal: RevisionRefusal) => void;
  /** Where a step left the remembered style of the project. The values are closed style values. */
  onMemoryDeviation?: (
    deviation: MemoryDeviation & { readonly runId: string; readonly projectId: string },
  ) => void;
  /** How long the run waits for its render, apart from the deadline of the other phases. */
  renderBudgetMs?: number;
}
/** Only the separate non-production composition may call this driver. The
 * production consumer still invokes runInfrastructure with no escape hatch. */
export async function runControlledAgentLoop(
  deps: ControlledLoopDependencies,
  id: string,
  outer: AbortSignal,
): Promise<void> {
  deps.runs.requireControlledReplay();
  if (!["synthetic_replay", "offline_http_fixture"].includes(deps.model.capabilities.evidence))
    throw new AgentError("forbidden");
  const { runs } = deps,
    lease = await runs.claim(id);
  if (!lease) return;
  const renderBudgetMs = checkedRenderBudget(deps.renderBudgetMs ?? AGENT_RENDER_BUDGET_MS);
  const phase = phaseClock(await runs.phaseDeadline(lease));
  const lost = new AbortController();
  let renewing = false;
  const heartbeat = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void runs
      .renew(lease)
      .catch(() => lost.abort())
      .finally(() => {
        renewing = false;
      });
  }, 250);
  let renderJob: string | null = null,
    project: string | null = null;
  let renderDeadline: number | null = null;
  const signal = AbortSignal.any([outer, lost.signal, phase.signal]);
  try {
    let session = await runs.loopSession(lease);
    if (session.profile_sha256 !== contentHash(deps.model.capabilities))
      throw new PlanningError("PROVIDER_UNAVAILABLE");
    if (
      (await runs.modelCalls(lease)).some(
        (c) => c.outcome === "running" || c.outcome === "unconfirmed",
      )
    )
      throw new PlanningError("PROVIDER_OUTCOME_UNCONFIRMED");
    const config = session.configuration;
    // Admission refuses such a run. One from before that check has nothing to do either.
    if (!hasVisibleText(config.creator.request)) throw new PlanningError("PLAN_INVALID");
    if (config.requiredCapabilities.some((c) => c === "captions" || c === "remove_silences"))
      throw new PlanningError("CAPABILITY_UNAVAILABLE");
    let run = await runs.workerView(lease);
    project = run.projectId;
    if (!run.source) throw new PlanningError("PLAN_INVALID");
    if (run.state === "Pending") await runs.move(lease, "Observing");
    const actor = await runs.workerActor(lease),
      original = await runs.originalTimeline(lease);
    const reportRejection = (toolName: string, toolVersion: string, code: string) => {
      try {
        deps.onToolRejected?.({
          runId: id,
          executionId: null,
          callerId: actor,
          projectId: run.projectId,
          toolName,
          toolVersion,
          code,
        });
      } catch {
        /* A failing log sink cannot turn a refusal into an admission. */
      }
    };
    const grant = runToolGrant(
      id,
      actor,
      { projectId: run.projectId, timelineId: run.source.timelineId },
      config,
      original,
    );
    // The capabilities are required, so a run whose level does not allow one of them cannot be done.
    const outside = grant.tools.filter((t) => !levelAllowsTool(grant.creativity, t.name));
    for (const t of outside) reportRejection(t.name, t.version, "creativity_denied");
    if (outside.length) throw new PlanningError("CAPABILITY_UNAVAILABLE");
    const guard = new RunToolGuard(
      grant,
      deps.registry,
      deps.authority,
      deps.executor,
      deps.onToolRejected,
    );
    // Every plan of this loop ends in a render, so a run without that permission stops here,
    // before any model call or edit.
    if (!guard.grant.permissions.includes("render"))
      throw new PlanningError("CAPABILITY_UNAVAILABLE");
    const shortForm = isShortFormRun(config) ? config : null;
    if (shortForm) {
      shortFormClip(original);
      if (!deps.evidence) throw new PlanningError("CAPABILITY_UNAVAILABLE");
    }
    const revision = isRevisionRun(config) ? config : null,
      target = shortForm?.shortForm.target,
      presets = deps.presets ?? platformPresets;
    // The plan format and prompt that know range removal are used only when the run has it.
    const removesRanges =
      !shortForm && !revision && config.requiredCapabilities.some((c) => c === "remove_ranges");
    const promptPin = creativityPrompt(
      shortForm
        ? SHORT_FORM_PROMPT
        : revision
          ? REVISION_PROMPT
          : {
              id: isHighlightRun(config) ? "highlight-score" : "agent-plan",
              version: removesRanges ? "1.1.0" : "1.0.0",
            },
      config.creator.creativity,
    );
    const contextRequest: ContextRequest = {
      actorId: actor,
      projectId: run.projectId,
      runId: id,
      expectedSourceSha256: run.source.stateSha256,
      prompt: promptPin,
      creator: config.creator,
      budget: {
        contextWindow: Math.min(262144, deps.model.capabilities.contextWindow),
        responseMargin: config.limits.maxOutputTokens + 1024,
        toolMargin: 4096,
      },
      ...(target ? { target: boundTarget(target, presets) } : {}),
    };
    // The model sees only the tools this run was granted, not every tool the worker pins.
    const source: AgentContextSource = {
      withSnapshot: (request, read) =>
        deps.source.withSnapshot(request, (s) =>
          read({
            ...s,
            tools: s.tools.filter((t) =>
              guard.grant.tools.some((g) => g.name === t.name && g.version === t.version),
            ),
          }),
        ),
    };
    const prompts = deps.prompts ?? packagedPrompts();
    let context = session.context_snapshot;
    if (context) {
      // Freeze observations for reproducibility, but never cache authorization.
      await source.withSnapshot(contextRequest, () => undefined);
      if (
        createHash("sha256").update(context.serialized).digest("hex") !== context.sha256 ||
        context.summary.contextSha256 !== context.sha256 ||
        prompts.load(promptPin.id, promptPin.version).templateHash !==
          context.summary.templateHash ||
        // Text that older rules made safe is never sent again, however intact it is.
        !hasCurrentSanitation(context) ||
        // Another target or another preset would change what the finished video has to be.
        !hasTarget(context, contextRequest.target)
      )
        throw new PlanningError("PLAN_INVALID");
    } else {
      const built = await buildAgentContext(source, prompts, contextRequest);
      if (!built.ok)
        throw new PlanningError(
          built.error === "budget_exceeded" ? "TOKEN_BUDGET" : "ANALYSIS_UNAVAILABLE",
        );
      context = built;
      await runs.freezeLoopContext(lease, context);
    }
    /** What a receipt has to say to be evidence for a call of this run. */
    const isReceiptOf = (receipt: ProviderReceipt, requestSha256: string) =>
      receipt.profileSha256 === session.profile_sha256 &&
      receipt.requestSha256 === requestSha256 &&
      receipt.modelId === deps.model.capabilities.modelId &&
      receipt.modelVersion === deps.model.capabilities.modelVersion &&
      receipt.provider === deps.model.capabilities.provider &&
      receipt.configurationVersion === deps.model.capabilities.configurationVersion &&
      receipt.evidence === deps.model.capabilities.evidence;
    // A call above its reservation ended the run, also when the worker was lost before it could say
    // so. This comes before any stored reply is used and before a failure becomes feedback. The
    // profile hash covers the prices, so the cost is that of the original ones.
    const ledger = await runs.modelCalls(lease);
    for (const [ordinal, prior] of ledger.entries()) {
      if (
        prior.ordinal !== ordinal ||
        prior.contextSha256 !== context.sha256 ||
        prior.providerProfile.profileSha256 !== session.profile_sha256 ||
        (prior.receipt
          ? !isReceiptOf(prior.receipt, prior.requestSha256)
          : prior.outcome === "succeeded" || prior.budgetStop)
      )
        throw new PlanningError("PLAN_INVALID");
      const stop =
        prior.budgetStop ??
        (prior.receipt &&
          budgetStopOf(deps.model.capabilities, prior.receipt.usage, prior.reservation));
      if (stop) throw new PlanningError(stop);
    }
    // Then a failure that ended the run, for the same reason.
    for (const prior of ledger) if (prior.failure !== null) unusableReply(prior);
    if (config.analysisRequirement === "transcript") {
      const envelope = JSON.parse(context.serialized) as {
        untrustedData: { analysis: { sections?: { transcript?: { status?: string } } }[] };
      };
      if (
        !envelope.untrustedData.analysis.length ||
        envelope.untrustedData.analysis.some((a) => a.sections?.transcript?.status !== "measured")
      )
        throw new PlanningError("ANALYSIS_UNAVAILABLE");
    }
    if ((await runs.workerView(lease)).state === "Observing") await runs.move(lease, "Planning");
    const refuse = (d: Extract<HighlightDecision, { status: "refused" }>): never => {
      const { status: _status, ...reason } = d;
      deps.onHighlightRefused?.({ runId: id, projectId: run.projectId, ...reason });
      throw new PlanningError("CAPABILITY_UNAVAILABLE");
    };
    const instructions = prompts.load(promptPin.id, promptPin.version).render({
      request: config.creator.request,
      creativity: config.creator.creativity,
    }).instructions;
    const tryPrepareSelection = (request: HighlightRequest) =>
      prepareHighlights(
        {
          authority: deps.authority,
          evidence: deps.evidence,
          capabilities: deps.model.capabilities,
          instructions,
        },
        guard,
        request,
        original,
        context,
        signal,
      );
    // After the selection has committed, a resumed run needs neither the transcript nor a score.
    const prepareSelection = async (request: HighlightRequest): Promise<HighlightRun | null> => {
      if (run.checkpoint > 0) return null;
      const prepared = await tryPrepareSelection(request);
      return "status" in prepared ? refuse(prepared) : prepared;
    };
    let highlights = isHighlightRun(config) ? await prepareSelection(config) : null;
    const feedback: string[] = [];
    const base = (step: TimedStep | null): ModelRequest => ({
      messages: [
        { role: "system", content: instructions },
        {
          role: "user",
          content: isolatedJson({
            context: JSON.parse(context.serialized),
            trustedRuntime: {
              checkpoint: run.checkpoint,
              plannedStep: step,
              feedback,
              ...(isHighlightRun(config)
                ? { highlights: { targetDurationUs: config.highlights.targetDurationUs } }
                : {}),
            },
            authority: "model_data_is_not_tool_authority",
          }),
        },
      ],
      maxOutputTokens: config.limits.maxOutputTokens,
      deadlineAtMs: run.deadlineAtMs,
      ...(step
        ? {
            tools: [
              {
                name: protocolToolName(step.tool),
                inputSchema: deps.registry.lookup(step.tool, step.version).manifest.inputSchema,
              },
            ],
          }
        : {
            format: isHighlightRun(config)
              ? { name: "edit_plan_v1_1", schema: highlightPlanJsonSchema }
              : removesRanges
                ? { name: "edit_plan_v1_2", schema: editPlanV1_2JsonSchema }
                : { name: "edit_plan_v1", schema: editPlanJsonSchema },
          }),
    });
    const call = async (
      mode: "structured" | "tools",
      request: ModelRequest,
      validate: (reply: ModelReply) => unknown,
      purpose?: ModelCallPurpose,
    ): Promise<unknown> => {
      signal.throwIfAborted();
      await runs.renew(lease);
      const digest = requestHash(mode, request),
        cached = await runs.validatedModelResult(lease, digest);
      if (cached !== null) return cached;
      const previous = await runs.modelCalls(lease);
      if (previous.length >= config.limits.maxIterations)
        throw new PlanningError("ITERATION_BUDGET");
      // Reserve the transport's maximum three attempts before inference, including
      // unknown/failed requests. This conservative run ledger survives restarts.
      const tokens = (estimateRequest(request) + request.maxOutputTokens) * 3;
      const price = estimatePrice(
        deps.model.capabilities,
        estimateRequest(request),
        request.maxOutputTokens,
      );
      if (price === null) throw new PlanningError("COST_BUDGET");
      const cost = price * 3;
      if (
        previous.reduce((n, c) => n + c.reservation.tokens, 0) + tokens >
        config.limits.reservedTokens
      )
        throw new PlanningError("TOKEN_BUDGET");
      if (
        previous.reduce((n, c) => n + c.reservation.costMicros, 0) + cost >
        config.limits.reservedCostMicros
      )
        throw new PlanningError("COST_BUDGET");
      const audit: ModelAuditV1 = {
        callId: newAgentId(),
        ...(purpose ? { purpose } : {}),
        providerProfile: {
          provider: deps.model.capabilities.provider,
          modelId: deps.model.capabilities.modelId,
          modelVersion: deps.model.capabilities.modelVersion,
          configurationVersion: deps.model.capabilities.configurationVersion,
          profileSha256: session.profile_sha256,
          evidence: deps.model.capabilities.evidence,
        },
        ordinal: previous.length,
        requestSha256: digest,
        contextSha256: context.sha256,
        promptId: context.summary.promptId,
        promptVersion: context.summary.promptVersion,
        templateHash: context.summary.templateHash,
        outcome: "running",
        reservation: { tokens, costMicros: cost },
        receipt: null,
        failure: null,
      };
      await runs.beginModelCall(lease, audit);
      let reply: ModelReply | null = null,
        failure: ModelAuditV1["failure"] = null,
        claimed: ProviderReceipt | null,
        rejection: unknown = null,
        validated: unknown = null;
      try {
        reply = await withSpan(
          "model call",
          {
            kind: "client",
            attributes: {
              "gen_ai.provider.name": deps.model.capabilities.provider,
              "gen_ai.request.model": deps.model.capabilities.modelId,
              "agent.run.id": id,
              "agent.model.call.id": audit.callId,
              "agent.model.mode": mode,
            },
          },
          async (span) => {
            const answer = await boundedOperation(() => deps.model[mode](request, signal), signal);
            span.set({
              "gen_ai.usage.input_tokens": answer.receipt?.usage?.inputTokens ?? 0,
              "gen_ai.usage.output_tokens": answer.receipt?.usage?.outputTokens ?? 0,
            });
            return answer;
          },
        );
        claimed = reply.receipt;
      } catch (e) {
        const error = e instanceof ProviderError ? e : new ProviderError("transport_unknown");
        failure = error.code;
        // Nobody knows whether that call was answered, so nothing can say what it used.
        claimed = failure === "transport_unknown" ? null : error.receipt;
      }
      // The same proof is asked of a reply and of a failure. What does not prove itself is not kept.
      const receipt =
        claimed &&
        ProviderReceiptV1Schema.safeParse(claimed).success &&
        isReceiptOf(claimed, digest) &&
        claimed.mode === mode &&
        claimed.deadlineAtMs === request.deadlineAtMs
          ? claimed
          : null;
      // Known before the reply can be used, and stored with it. A valid reply above the reservation
      // is not used, and an unusable one is not repaired.
      const budgetStop =
        receipt && budgetStopOf(deps.model.capabilities, receipt.usage, audit.reservation);
      if (reply) {
        if (!receipt) failure = "invalid_response";
        else
          try {
            validated = validate(reply);
          } catch (error) {
            failure = "invalid_response";
            rejection = error;
          }
      }
      const finished: ModelAuditV1 = {
        ...audit,
        outcome:
          failure === null
            ? "succeeded"
            : failure === "transport_unknown"
              ? "unconfirmed"
              : "failed",
        receipt,
        failure,
        ...(budgetStop ? { budgetStop } : {}),
      };
      await runs.finishModelCall(
        lease,
        finished,
        failure !== null || budgetStop ? null : validated,
      );
      if (budgetStop) throw new PlanningError(budgetStop);
      if (failure === null) return validated;
      if (rejection instanceof PlanningError && rejection.code !== "PLAN_INVALID") throw rejection;
      return unusableReply(finished);
    };
    const validatePlan = (value: unknown): EditPlan => {
      if (isHighlightRun(config))
        return validateHighlightPlan(value, original, context, deps.registry, config);
      if (isShortFormRun(config))
        return resumeShortForm(value, presets, original, context, deps.registry, config);
      // A revision plan comes from a reading, never from a reply, and is checked below.
      if (isRevisionRun(config)) throw new PlanningError("PLAN_INVALID");
      try {
        return validateEditPlan(value, original, context, deps.registry, config);
      } catch (error) {
        if (error instanceof SilenceRemovalRefused)
          reportRejection("editing.remove-ranges", "1.0.0", error.reason);
        throw error;
      }
    };
    const reportSkip = ({ stage, reason }: SkippedStage) =>
      deps.onStageSkipped?.({ runId: id, projectId: run.projectId, stage, reason });
    /** Stored first: the run view says what a finished video lacks. */
    const skipStage = async (skipped: SkippedStage) => {
      if (await runs.recordSkippedStage(lease, skipped)) reportSkip(skipped);
    };
    const refuseShortForm = (refusal: ShortFormRefused["refusal"]): never => {
      deps.onShortFormRefused?.({ runId: id, projectId: run.projectId, ...refusal });
      throw new ShortFormRefused(refusal);
    };
    /** The text does not settle the video, so the creator has to set the platform and the length. */
    const targetRequired = ({ platform, durationSeconds }: ShortFormIntent): never =>
      refuseShortForm({
        code: "target_required",
        platform: platform.kind === "explicit" ? platform.value : null,
        requestedDurationUs:
          durationSeconds.kind === "explicit"
            ? String(BigInt(durationSeconds.value) * 1_000_000n)
            : null,
        maximumDurationUs: null,
      });
    /** What the creator asks for: the fields of the request, or else its text. */
    const intentOf = (c: NonNullable<typeof shortForm>): ShortFormIntent =>
      target ? targetIntent(target) : shortFormIntent(c.creator, presets);
    /** No plan leaves what the request itself states, whichever reading it follows from. A stated
     * length above the cap is refused with the cap. A plan that follows from a misread text is
     * refused too, and nothing is put right by guessing. No reading can leave a target, so a plan
     * that does was changed. */
    const accept = (intent: ShortFormIntent, plan: EditPlanV1_3): EditPlanV1_3 => {
      const { platform, durationSeconds } = intent;
      if (durationSeconds.kind === "explicit") {
        const refusal = shortFormRefusal(
          {
            platform: platform.kind === "explicit" ? platform.value : plan.constraints.platform,
            durationSeconds: durationSeconds.value,
          },
          presets,
        );
        if (refusal) return refuseShortForm(refusal);
      }
      if (
        durationSeconds.kind === "unclear" ||
        contradictsIntent(intent, plan.constraints, presets)
      ) {
        if (target) throw new PlanningError("PLAN_INVALID");
        return targetRequired(intent);
      }
      return plan;
    };
    /** The model reads the request; the plan that follows from it is built here. When that plan
     * leaves the remembered style, the model gets the warning and reads the request once more
     * before anything is edited. Its second reading counts, whether it changed or not. The first
     * plan stays only when the request itself shows that the second reading alone is wrong.
     *
     * A run that stopped before its plan was stored takes the same path again. Each attempt in the
     * ledger answers for itself, by its place, its purpose and its request, so the messages, the
     * feedback and the charges are those of a run that never stopped. */
    const readShortForm = async (c: NonNullable<typeof shortForm>): Promise<EditPlan> => {
      const recorded = await runs.modelCalls(lease),
        intent = intentOf(c);
      let attempts = 0;
      const read = async (
        purpose: ModelCallPurpose,
        warnings: readonly MemoryDeviation[] = [],
      ): Promise<{ call: number; reading: ShortFormReading | null }> => {
        const request = shortFormReadingRequest(
            c,
            presets,
            feedback,
            instructions,
            run.deadlineAtMs,
            warnings,
          ),
          index = attempts++,
          prior = recorded[index];
        let value: unknown;
        if (prior) {
          const digest = requestHash("structured", request);
          // Another build wrote this ledger, or it did not say what the call was for. Asking again
          // would charge the run twice, and a guess could turn a warning into a failed reading.
          if (prior.purpose !== purpose || prior.requestSha256 !== digest)
            throw new PlanningError("PLAN_INVALID");
          if (prior.outcome === "succeeded") {
            value = await runs.validatedModelResult(lease, digest);
            if (value === null) throw new PlanningError("PLAN_INVALID");
          } else value = unusableReply(prior);
        } else
          value = await call(
            "structured",
            request,
            (reply) => validateShortFormReading(reply.structured, presets, target),
            purpose,
          );
        return {
          call: index,
          reading: value === null ? null : validateShortFormReading(value, presets, target),
        };
      };
      const planned = (reading: ShortFormReading): EditPlanV1_3 => {
        try {
          return planShortForm(reading, presets, original, context, deps.registry, c);
        } catch (error) {
          if (error instanceof ShortFormRefused) return refuseShortForm(error.refusal);
          throw error;
        }
      };
      const prepared = (p: EditPlanV1_3) => tryPrepareSelection(shortFormHighlights(c, p));
      const choose = async (): Promise<EditPlanV1_3> => {
        // Neither answer depends on a reading, so none is paid for.
        if (target) {
          const refusal = shortFormRefusal(
            {
              platform: target.platform,
              durationSeconds: Number(target.durationUs) / 1_000_000,
            },
            presets,
          );
          if (refusal) return refuseShortForm(refusal);
        } else if (intent.durationSeconds.kind === "unclear") return targetRequired(intent);
        let first = await read("reading");
        while (!first.reading) {
          // The event for it was written together with the failed call.
          feedback.push("reading_validation_failed");
          first = await read("reading");
        }
        // No reading can make a request possible that names a platform and a length above its cap.
        if (intent.platform.kind === "explicit" && intent.durationSeconds.kind === "explicit") {
          const refusal = shortFormRefusal(
            { platform: intent.platform.value, durationSeconds: intent.durationSeconds.value },
            presets,
          );
          if (refusal) return refuseShortForm(refusal);
        }
        const reading = first.reading,
          plan = planned(reading),
          warnings = shortFormWarnings(plan, context);
        // The configuration keeps one call for a repair. The warning takes it, so it is left out
        // when an unusable reply has used that call.
        if (feedback.length || !warnings.length) return accept(intent, plan);
        const second = await read("warning", warnings),
          keepFirst = (rejected: WarningRejection): EditPlanV1_3 => ({
            ...plan,
            warning: { call: second.call, selectedCall: first.call, rejected },
          });
        if (!second.reading) {
          // No other reading exists, so the first one has to stand on its own.
          accept(intent, plan);
          const own = await prepared(plan);
          return "status" in own ? refuse(own) : keepFirst("reply_invalid");
        }
        const other = second.reading;
        /** The first plan, when the request shows that only the second reading is wrong and the
         * same evidence allows the first. Otherwise the failure is the answer of the run. */
        const keepOr = async (
          rejected: WarningRejection,
          fail: () => EditPlanV1_3,
        ): Promise<EditPlanV1_3> =>
          introducedBySecond(intent, reading, other, presets) &&
          !("status" in (await prepared(plan)))
            ? keepFirst(rejected)
            : fail();
        const refusal = shortFormRefusal(other, presets);
        if (refusal) return keepOr(refusal.code, () => refuseShortForm(refusal));
        const next = planned(other);
        if (next.targetDurationUs !== plan.targetDurationUs) {
          const result = await prepared(next);
          if ("status" in result)
            switch (result.code) {
              // Only the duration differs from what the first plan asks of the same source.
              case "invalid_target":
              case "source_too_long":
              case "source_too_short":
                return keepOr(result.code, () => refuse(result));
              default:
                return refuse(result);
            }
        }
        if (contradictsIntent(intent, other, presets))
          return keepOr("request_conflict", () => accept(intent, next));
        return {
          ...accept(intent, next),
          warning: { call: second.call, selectedCall: second.call, rejected: null },
        };
      };
      const chosen = await choose();
      // A call without a purpose is no reading, so it never becomes feedback for one. A reading that
      // this path did not reach belongs to another path.
      if (recorded.slice(attempts).some((prior) => prior.purpose))
        throw new PlanningError("PLAN_INVALID");
      return chosen;
    };
    /** What a reading is resolved against. Only a removal needs the words of the video. */
    const revisionFacts = async (
      c: LoopConfigurationV1_4,
      reading: RevisionReading,
    ): Promise<RevisionFacts> => {
      const transcripts = new Map<string, RevisionTranscript>(),
        assets = reading.intent === "remove" ? pictureClips(original).map((x) => x.sourceId!) : [],
        { analysis } = (JSON.parse(context.serialized) as ContextFacts).untrustedData;
      for (const assetId of new Set<string>(assets)) {
        const transcript = analysis.find((a) => a.assetId === assetId)?.sections?.transcript;
        if (!deps.evidence || transcript?.status !== "measured") continue;
        const pinned = pinnedAnalysis(context, assetId);
        try {
          const { words } = await readTranscript(deps, guard, assetId, pinned, signal);
          transcripts.set(assetId, {
            ...pinned,
            words: words.map((w) => ({
              text: w.text,
              startUs: BigInt(w.startUs),
              endUs: BigInt(w.endUs),
            })),
          });
        } catch (error) {
          // Evidence that does not qualify is no evidence. A refused access stops the run.
          if (!(error instanceof ToolError) || error.code !== "invalid_subject") throw error;
        }
      }
      return { original, actorId: actor, context, registry: deps.registry, config: c, transcripts };
    };
    /** The model reads the request; trusted code finds the place and builds the one step. */
    const readRevision = async (c: LoopConfigurationV1_4): Promise<EditPlan> => {
      for (;;) {
        const value = await call(
          "structured",
          revisionReadingRequest(c, feedback, instructions, run.deadlineAtMs),
          (reply) => validateRevisionReading(reply.structured, c),
        );
        if (value === null) {
          feedback.push("reading_validation_failed");
          await runs.planningFeedback(lease);
          continue;
        }
        const reading = validateRevisionReading(value, c);
        try {
          return planRevision(reading, await revisionFacts(c, reading));
        } catch (error) {
          if (error instanceof RevisionRefused) {
            const { reason } = error;
            deps.onRevisionRefused?.({ runId: id, projectId: run.projectId, reason });
            // The CP2 gate reports like it does for every other plan.
            if (reason === "silence_unqualified" || reason === "silence_evidence_unavailable")
              reportRejection("editing.remove-ranges", "1.0.0", reason);
          }
          throw error;
        }
      }
    };
    let plan = session.plan;
    if (!plan) {
      // A previously failed attempt contributes bounded feedback after restart;
      // raw provider responses and transcript text never become audit messages.
      // A short-form run has two kinds of attempt and replays them one by one instead.
      if (!shortForm)
        for (const prior of await runs.modelCalls(lease))
          if (prior.outcome === "failed")
            feedback.push(revision ? "reading_validation_failed" : "prior_validation_failed");
      if (shortForm) {
        plan = await readShortForm(shortForm);
        await runs.commitPlan(lease, plan);
        if (plan.schemaVersion === "1.3.0") plan.skipped.forEach(reportSkip);
      }
      if (revision) {
        plan = await readRevision(revision);
        await runs.commitPlan(lease, plan);
      }
      while (!plan) {
        const value = await call("structured", base(null), (reply) =>
          validatePlan(reply.structured),
        );
        if (value !== null) {
          plan = validatePlan(value);
          await runs.commitPlan(lease, plan);
          break;
        }
        feedback.push("plan_validation_failed");
        await runs.planningFeedback(lease);
      }
    } else if (revision) {
      // Once the step is saved, its receipt is the evidence. The transcript may have changed since.
      if (plan.schemaVersion !== "1.4.0") throw new PlanningError("PLAN_INVALID");
      if (run.checkpoint === 0)
        plan = resumeRevision(plan, await revisionFacts(revision, plan.reading));
    } else {
      plan = validatePlan(plan);
      // A plan of an older build may have been chosen without this check.
      if (shortForm && plan.schemaVersion === "1.3.0") accept(intentOf(shortForm), plan);
    }
    if (shortForm && plan.schemaVersion === "1.3.0")
      highlights = await prepareSelection(shortFormHighlights(shortForm, plan));
    /** Scores every batch, then builds the tool input. The last stored reply also holds the
     * decision, so the reason for each cut or for a refusal survives with the run. */
    const scoreHighlights = async (h: HighlightRun) => {
      let scores: ReturnType<typeof validateHighlightScores> = [];
      for (let batch = 0; batch < h.batches.length;) {
        const units = h.batches[batch]!,
          last = batch === h.batches.length - 1;
        const value = await call(
          "structured",
          highlightScoreRequest(h, batch, instructions, run.deadlineAtMs),
          (reply) => {
            const checked = validateHighlightScores(reply.structured, units);
            return {
              scores: checked,
              ...(last ? { decision: decideHighlights(h, [...scores, ...checked]) } : {}),
            };
          },
        );
        if (value === null) {
          await runs.planningFeedback(lease);
          continue;
        }
        const { scores: stored } = value as { scores: unknown };
        scores = [...scores, ...validateHighlightScores({ scores: stored }, units)];
        batch++;
      }
      const decision = decideHighlights(h, scores);
      return decision.status === "refused" ? refuse(decision) : highlightToolInput(h, scores);
    };
    if ((await runs.workerView(lease)).state === "Planning") await runs.move(lease, "Executing");
    run = await runs.workerView(lease);
    const finished = new Set<ShortFormStage>();
    let transcript: PinnedTranscript | null = null;
    /** Hesitations of the next clip that has some, or null when this stage has nothing left to do. */
    const cleanupInput = async (p: EditPlanV1_3, attempts: number): Promise<unknown> => {
      const assetId = p.selectedMedia[0]!,
        pinned = pinnedAnalysis(context, assetId);
      transcript ??= await readTranscript(deps, guard, assetId, pinned, signal);
      const style = p.steps.some((s) => s.id === "captions")
        ? shortFormCaptions(p.output, context)
        : null;
      const proposal = proposeCleanup(
        await deps.authority.timeline(run.projectId, run.source!.timelineId),
        {
          assetId,
          words: transcript.words,
          facts: JSON.parse(context.serialized) as ContextFacts,
          targetUs: BigInt(p.targetDurationUs),
          captions: style && captionRules(p.output.width, p.output.height, style),
        },
      );
      // The later stages keep their share of the tool budget.
      const later = p.steps.length - 1 - p.steps.findIndex((s) => s.id === "cleanup"),
        outcome =
          typeof proposal === "string"
            ? proposal
            : attempts + later >= config.limits.maxTools
              ? "tool_limit"
              : null;
      if (outcome === null)
        return {
          ...(proposal as CleanupProposal),
          sourceSha256: pinned.sourceSha256,
          analysisSha256: pinned.documentSha256,
        };
      const cleaned = (await runs.stepAttempts(lease)).some(
        (a) => a.tool === "editing.remove-ranges",
      );
      // A stage that cut every hesitation it found left nothing out.
      if (outcome !== "nothing_to_remove" || !cleaned)
        await skipStage({ stage: "cleanup", reason: outcome });
      finished.add("cleanup");
      return null;
    };
    while (run.state === "Executing") {
      const attempts = run.planning?.toolAttempts ?? run.checkpoint;
      let step: EditPlan["steps"][number] | null = null;
      if (plan.schemaVersion === "1.3.0") {
        const next = nextShortFormStep(plan, await runs.stepAttempts(lease), finished);
        for (const stage of next.rejected) await skipStage({ stage, reason: "tool_rejected" });
        step = next.step;
      } else step = plan.steps[run.checkpoint] ?? null;
      if (!step) break;
      let input: unknown = null;
      if (step.tool === "editing.remove-ranges" && plan.schemaVersion === "1.3.0") {
        input = await cleanupInput(plan, attempts);
        if (input === null) continue;
      }
      if (attempts >= config.limits.maxTools) throw new PlanningError("TOOL_BUDGET");
      if (step.tool === "editing.select-highlights") {
        // The same scores give the same proposal, so a failed step is not tried again.
        if (!highlights || attempts > 0) throw new PlanningError("PLAN_INVALID");
        input = await scoreHighlights(highlights);
      } else if (plan.schemaVersion === "1.4.0") {
        // The same input gives the same result, so a failed step is not tried again.
        if (attempts > 0) throw new PlanningError("PLAN_INVALID");
        input = plan.steps[0]!.input;
      } else if (step.tool === "editing.reframe-video" || step.tool === "editing.add-caption") {
        if (plan.schemaVersion !== "1.3.0") throw new PlanningError("PLAN_INVALID");
        input = shortFormStepInput(step, plan, context);
      } else if (input === null) {
        // Only a plan with timed steps comes here: cleanup already has its input.
        const timed = step as TimedStep,
          expected = stepInput(timed);
        while (input === null) {
          input = await call("tools", base(timed), (reply) => {
            if (
              reply.calls.length !== 1 ||
              reply.calls[0]!.name !== protocolToolName(timed.tool) ||
              contentHash(reply.calls[0]!.arguments) !== contentHash(expected)
            )
              throw new PlanningError("PLAN_INVALID");
            deps.registry.validate(
              deps.registry.lookup(timed.tool, timed.version),
              "input",
              reply.calls[0]!.arguments,
            );
            return reply.calls[0]!.arguments;
          });
          if (input === null) {
            feedback.push("tool_validation_failed");
            await runs.planningFeedback(lease);
          }
        }
      }
      const tool: ToolCall = {
        name: step.tool,
        version: step.version,
        callerId: actor,
        projectId: run.projectId,
        resource: { kind: "timeline", id: run.source!.timelineId },
        input,
      };
      signal.throwIfAborted();
      await runs.renew(lease);
      // Before the durable step intent, so a rejected call leaves no trace of having started.
      await guard.authorize(tool, signal);
      const warn = (deviations: readonly MemoryDeviation[]) => {
        for (const d of deviations) {
          // The name of the field only. Its remembered value is in the context, as untrusted data.
          feedback.push(`${d.code}:${d.field}`);
          deps.onMemoryDeviation?.({ runId: id, projectId: run.projectId, ...d });
        }
      };
      if (!(await executeAgentTool(runs, lease, guard, tool, signal, true, warn))) {
        const current = await runs.get(actor, run.projectId, id);
        if (current.state !== "Executing") return;
        feedback.push("tool_rejected_without_timeline_commit");
        run = await runs.workerView(lease);
        continue;
      }
      run = await runs.workerView(lease);
    }
    if (run.state === "Executing") {
      if (plan.schemaVersion === "1.3.0") {
        validateShortFormResult(
          plan,
          await deps.authority.timeline(run.projectId, run.source!.timelineId),
        );
        // After the edits, so the memory is tied to the timeline that has the style.
        if (guard.grant.tools.some((t) => t.name === MEMORY_TOOL.name)) {
          const captioned = (await runs.stepAttempts(lease)).some(
            (a) => a.tool === "editing.add-caption" && a.outcome === "succeeded",
          );
          for (const input of shortFormDecisions(plan, context, captioned)) {
            await runs.renew(lease);
            const code = await recordStyleDecision(
              guard,
              {
                ...MEMORY_TOOL,
                callerId: actor,
                projectId: run.projectId,
                resource: { kind: "timeline", id: run.source!.timelineId },
                input,
              },
              signal,
            );
            // The video is complete without it, so the run goes on and only the log says it.
            if (code) reportRejection(MEMORY_TOOL.name, MEMORY_TOOL.version, code);
          }
        }
      }
      await runs.move(lease, "Rendering");
    }
    run = await runs.workerView(lease);
    if (run.state === "Rendering") {
      guard.requirePermission("render");
      const admission = await runs.beginRender(lease, renderBudgetMs);
      renderDeadline = admission.deadlineAtMs;
      phase.extend(renderDeadline);
      session = await runs.loopSession(lease);
      renderJob = session.render_job_id;
      if (!renderJob) {
        const admitted = await runs.renderAdmission(lease, async (receiptId, actorId, timeline) => {
          const input = { runId: id, receiptId, actorId, projectId: run.projectId, timeline };
          return boundedOperation(
            () =>
              admission.resumed
                ? deps.render.reconcile(input, signal)
                : deps.render.start(input, signal),
            signal,
          );
        });
        if (!admitted) throw new PlanningError("RENDER_UNCONFIRMED");
        renderJob = admitted.jobId;
        await runs.attachRender(lease, renderJob);
      }
      if (session.render_outcome === "succeeded") {
        const current = await deps.authority.timeline(run.projectId, run.source!.timelineId);
        validateRenderProof(
          session.render_output as Parameters<typeof validateRenderProof>[0],
          current,
          renderJob,
        );
      } else {
        // A render takes minutes, so the polls slow down. The heartbeat still sees a cancellation
        // within its own interval.
        let pause = 100;
        for (;;) {
          signal.throwIfAborted();
          await runs.renew(lease);
          const status = await boundedOperation(
            () => deps.render.inspect(run.projectId, renderJob!, signal),
            signal,
          );
          if (status.status === "failed") throw new PlanningError("RENDER_FAILED");
          if (status.status === "completed") {
            const current = await deps.authority.timeline(run.projectId, run.source!.timelineId);
            validateRenderProof(status.proof, current, renderJob);
            await runs.finishRender(lease, status.proof);
            break;
          }
          await delay(pause, signal);
          pause = Math.min(1000, pause * 2);
        }
      }
      await runs.move(lease, "Evaluating");
    }
    if ((await runs.workerView(lease)).state === "Evaluating") {
      const current = await runs.loopSession(lease);
      if (current.render_outcome !== "succeeded") throw new PlanningError("OUTPUT_INVALID");
      await runs.move(lease, "Completed");
    }
  } catch (e) {
    // Past its deadline no write of this lease is accepted, so the ledger ends the run itself.
    if (renderDeadline !== null && Date.now() >= renderDeadline && !outer.aborted)
      return await runs.expireRender(lease);
    if (e instanceof PlanningError)
      await runs.planningStop(
        lease,
        e.code,
        e instanceof ShortFormRefused || e instanceof RevisionRefused ? e.refusal : null,
      );
    else if (e instanceof ToolError) await runs.failTool(lease);
    else if (!(e instanceof AgentError) && !signal.aborted)
      await runs.move(lease, "Failed", "INTERNAL");
    if (e instanceof AgentError || signal.aborted) throw new AgentError("fenced");
  } finally {
    clearInterval(heartbeat);
    phase.stop();
    if (project) {
      const cleanup = AbortSignal.timeout(5000);
      await boundedOperation(async () => {
        const generation = await runs.renderCancellationGeneration(lease);
        cleanup.throwIfAborted();
        if (generation !== null) await deps.render.cancel(id, project!, renderJob, generation);
      }, cleanup);
    }
  }
}
/** What a failed call means for the run: null when another reply may be better, and otherwise the
 * stop. A recorded failure means the same after a restart. */
function unusableReply(call: Pick<ModelAuditV1, "failure" | "receipt">): null {
  if (isRepairable(call)) return null;
  switch (call.failure) {
    // An answer came, may have been charged, and did not show its usage. Its reservation stays
    // charged and nothing is sent after it.
    case "invalid_response":
    case "truncated":
      throw new PlanningError("PROVIDER_INVALID_RESPONSE");
    case "transport_unknown":
      throw new PlanningError("PROVIDER_OUTCOME_UNCONFIRMED");
    case "refused":
      throw new PlanningError("PROVIDER_REFUSED");
    case "budget_exceeded":
      throw new PlanningError("TOKEN_BUDGET");
    default:
      throw new PlanningError("PROVIDER_UNAVAILABLE");
  }
}
/** The analysis that the frozen context pins, read with the same checks as for a selection. */
async function readTranscript(
  deps: Pick<ControlledLoopDependencies, "authority" | "evidence">,
  guard: RunToolGuard,
  assetId: string,
  pinned: ReturnType<typeof pinnedAnalysis>,
  signal: AbortSignal,
): Promise<PinnedTranscript> {
  const { projectId, callerId, assetIds } = guard.grant;
  if (!deps.evidence || !assetIds.includes(assetId)) throw new ToolError("denied");
  await withAbort(
    deps.authority.authorize({ callerId, projectId, resource: { kind: "asset", id: assetId } }, [
      "project.read",
      "asset.read",
      "analysis.read",
    ]),
    signal,
  );
  return withAbort(
    deps.evidence.read(projectId, assetId, pinned.sourceSha256, pinned.documentSha256, signal),
    signal,
  );
}
/** Aborts at the end of the current phase, which a render request moves. */
function phaseClock(deadlineAtMs: number) {
  const expired = new AbortController();
  let timer: NodeJS.Timeout;
  const extend = (at: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => expired.abort(), Math.max(1, at - Date.now()));
  };
  extend(deadlineAtMs);
  return { signal: expired.signal, extend, stop: () => clearTimeout(timer) };
}
/** A misbehaving adapter cannot keep a lease alive past cancellation/deadline.
 * An aborted operation may have an unknown outcome, so its durable intent is
 * never replayed. Handlers remain attached to late promise rejections. */
export async function boundedOperation<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      signal.removeEventListener("abort", stop);
      reject(new ProviderError("transport_unknown"));
    };
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return operation();
      })
      .then(
        (value) => {
          signal.removeEventListener("abort", stop);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", stop);
          reject(error);
        },
      );
  });
}
async function delay(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      reject(new AgentError("fenced"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}
