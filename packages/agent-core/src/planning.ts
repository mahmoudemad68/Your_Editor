import { ACOUSTIC_SILENCE_PRODUCER, SILENCE_REMOVAL_QUALIFICATION } from "@editagent/analysis-core";
import {
  Timeline,
  TrimClip,
  SplitClip,
  applyCommand,
  createUuidV7,
  frameRate,
  frameTime,
  proposeRangeRemoval,
  renderDimensions,
  snapToFrame,
} from "@editagent/domain";
import type { TransactionSql } from "@editagent/job-queue";
import { contentHash, validateEditingParameters, type ToolRegistry } from "@editagent/tool-sdk";
import {
  EditPlanV1Schema,
  EditPlanV1_2Schema,
  RenderValidationV1Schema,
  type RenderValidationV1,
  type EditPlanV1,
  type EditPlanV1_2,
  type PlanningStop,
  type LoopConfigurationV1,
} from "@editagent/schemas";
import { createHash } from "node:crypto";
import type { ContextResult } from "./context.js";

export class PlanningError extends Error {
  constructor(readonly code: PlanningStop) {
    super(code);
    this.stack = `PlanningError: ${code}`;
  }
}
/** Automatic silence removal stays off while CP2 is NOT_MET (US-206). The type stops compiling when
 * the qualification changes: whoever changes it must first bind every range to its analysis
 * evidence with assertSafeAutomaticSilenceRemoval, and not only drop this refusal. */
const silenceQualification: "NOT_MET" = SILENCE_REMOVAL_QUALIFICATION;
/** A plan proposed to remove silence, or a range that nothing shows to be audible. The run stops
 * with a code its stored audit already has. */
export class SilenceRemovalRefused extends PlanningError {
  readonly qualification = silenceQualification;
  constructor(readonly reason: "silence_unqualified" | "silence_evidence_unavailable") {
    super(reason === "silence_unqualified" ? "CAPABILITY_UNAVAILABLE" : "ANALYSIS_UNAVAILABLE");
  }
}
export type SuccessfulContext = Extract<ContextResult, { ok: true }>;
export const protocolToolName = (name: string): string =>
  name.replaceAll(".", "__").replaceAll("-", "_") + "__1_0_0";
/** A step whose times the model proposes. Plan 1.0.0 knows a subset of these. */
export type TimedStep = EditPlanV1_2["steps"][number];
export function stepInput(step: TimedStep): Record<string, unknown> {
  if (step.tool === "editing.remove-ranges")
    return {
      clipId: step.clipId,
      ranges: step.ranges,
      // Padding only shapes silence cuts, which this loop refuses.
      paddingUs: "0",
      minimumClipUs: step.minimumClipUs,
    };
  return step.tool === "editing.trim-video"
    ? { clipId: step.clipId, startUs: step.startUs, endUs: step.endUs }
    : { clipId: step.clipId, atUs: step.atUs };
}
const toolCapability = {
  "editing.trim-video": "trim",
  "editing.split-video": "split",
  "editing.remove-ranges": "remove_ranges",
} as const;
type RemoveRangesStep = Extract<TimedStep, { tool: "editing.remove-ranges" }>;
export interface ContextFacts {
  authorizedTools: { name: string; version: string; manifestSha256: string }[];
  untrustedData: {
    analysis: {
      assetId: string;
      sections?: {
        transcript?: { status: string };
        audio?: {
          status: string;
          provenance?: { analyzer: string; analyzerVersion: string };
          silence?: "not_measured";
        };
        faces?: { status: string };
      };
    }[];
    selection: {
      transcript: { assetId: string; documentLanguage?: string | null }[];
      silence: { assetId: string; startUs: string; endUs: string }[];
    };
  };
  truncation: { silence: { omitted: number }; speech: { total: number } };
}
interface Span {
  readonly startUs: bigint;
  readonly endUs: bigint;
}
/** Without measured acoustic silence for the asset, any range may be silence. */
export function hasSilenceEvidence(
  assetId: string,
  { untrustedData: { analysis } }: ContextFacts,
): boolean {
  const audio = analysis.find((a) => a.assetId === assetId)?.sections?.audio;
  return (
    audio?.status === "measured" &&
    audio.provenance?.analyzer === ACOUSTIC_SILENCE_PRODUCER.analyzer &&
    audio.provenance.analyzerVersion === ACOUSTIC_SILENCE_PRODUCER.analyzerVersion &&
    audio.silence !== "not_measured"
  );
}
/** Missing evidence fails closed, under any label. */
function requireSilenceEvidence(step: RemoveRangesStep, assetId: string, facts: ContextFacts) {
  if (step.ranges.some((r) => r.source === "silence"))
    throw new SilenceRemovalRefused("silence_unqualified");
  if (!hasSilenceEvidence(assetId, facts))
    throw new SilenceRemovalRefused("silence_evidence_unavailable");
}
/** The source label is a model claim. A cut that is mostly acoustic silence in the frozen
 * analysis is silence under any label, and so is one past the evidence that fitted the context.
 * `cuts` are the merged source ranges that really go: overlapping requests can each be half
 * audible while the cut they form is not. */
export function hasSilentCut(cuts: readonly Span[], assetId: string, facts: ContextFacts): boolean {
  const silence = facts.untrustedData.selection.silence
      .filter((s) => s.assetId === assetId)
      .map((s) => ({ startUs: BigInt(s.startUs), endUs: BigInt(s.endUs) })),
    known = silence.reduce((end, s) => (s.endUs > end ? s.endUs : end), 0n);
  return cuts.some((cut) => {
    let silent = 0n;
    for (const s of silence) {
      const from = s.startUs > cut.startUs ? s.startUs : cut.startUs,
        to = s.endUs < cut.endUs ? s.endUs : cut.endUs;
      if (from < to) silent += to - from;
    }
    return (
      silent * 2n > cut.endUs - cut.startUs ||
      (facts.truncation.silence.omitted > 0 && cut.endUs > known)
    );
  });
}
/** Time that a set of ranges covers, counting an overlap once. */
function covered(ranges: readonly Span[]): bigint {
  let total = 0n,
    end = 0n;
  for (const r of [...ranges].sort((a, b) => (a.startUs < b.startUs ? -1 : 1))) {
    const from = r.startUs > end ? r.startUs : end;
    if (r.endUs > from) {
      total += r.endUs - from;
      end = r.endUs;
    }
  }
  return total;
}
/** Validation is against frozen, authorized facts, not spelling or model claims.
 * Domain simulation is pure; only the later ToolExecutor admits real effects. */
export function validateEditPlan(
  raw: unknown,
  original: Timeline,
  context: SuccessfulContext,
  registry: ToolRegistry,
  configuration: LoopConfigurationV1,
): EditPlanV1 | EditPlanV1_2 {
  // Each format is refused in a run of the other kind.
  const parsed = (
    configuration.requiredCapabilities.includes("remove_ranges")
      ? EditPlanV1_2Schema
      : EditPlanV1Schema
  ).safeParse(raw);
  if (!parsed.success) throw new PlanningError("PLAN_INVALID");
  const p = parsed.data,
    s = original.toSnapshot(),
    provenance = context.summary;
  if (
    p.projectId !== s.projectId ||
    p.timelineId !== s.id ||
    p.sourceSha256 !== contentHash(s) ||
    p.provenance.contextSha256 !== context.sha256 ||
    p.provenance.promptId !== provenance.promptId ||
    p.provenance.promptVersion !== provenance.promptVersion ||
    p.provenance.templateHash !== provenance.templateHash ||
    p.stopCriteria.afterSteps !== p.steps.length
  )
    throw new PlanningError("PLAN_INVALID");
  if (p.steps.length > configuration.limits.maxTools) throw new PlanningError("TOOL_BUDGET");
  for (const capability of configuration.requiredCapabilities) {
    if (capability === "captions" || capability === "remove_silences")
      throw new PlanningError("CAPABILITY_UNAVAILABLE");
    if (capability !== "render" && !p.steps.some((s) => toolCapability[s.tool] === capability))
      throw new PlanningError("PLAN_INVALID");
  }
  if (p.steps.some((s) => !configuration.requiredCapabilities.includes(toolCapability[s.tool])))
    throw new PlanningError("PLAN_INVALID");
  const removals = p.steps.flatMap((s) => (s.tool === "editing.remove-ranges" ? [s] : []));
  // Only range removal changes the duration, and only downwards. No reviewed tool resizes the
  // composition or adds/removes tracks/components.
  if (
    removals.length
      ? BigInt(p.targetDurationUs) > BigInt(s.composition.durationUs)
      : p.targetDurationUs !== s.composition.durationUs
  )
    throw new PlanningError("CAPABILITY_UNAVAILABLE");
  const media = new Map(s.sources.map((x) => [x.id, x])),
    clips = new Set(s.tracks.flatMap((t) => t.clips).map((c) => c.id));
  if (
    new Set(p.selectedMedia).size !== p.selectedMedia.length ||
    p.selectedMedia.some((id) => !media.has(id))
  )
    throw new PlanningError("PLAN_INVALID");
  for (const segment of p.segments) {
    const source = media.get(segment.assetId);
    if (
      !source ||
      !p.selectedMedia.includes(source.id) ||
      BigInt(segment.startUs) >= BigInt(segment.endUs) ||
      BigInt(segment.endUs) > BigInt(source.durationUs)
    )
      throw new PlanningError("PLAN_INVALID");
  }
  const wire = JSON.parse(context.serialized) as ContextFacts;
  const ids = new Set<string>();
  let simulated = original,
    rippled = false,
    // What the removal steps ask for, and into how many cuts it merges.
    requestedUs = 0n,
    cutCount = 0;
  const rate = frameRate(
    BigInt(s.composition.frameRate.numerator),
    BigInt(s.composition.frameRate.denominator),
  );
  for (let index = 0; index < p.steps.length; index++) {
    const step = p.steps[index]!;
    if (
      ids.has(step.id) ||
      !clips.has(step.clipId) ||
      new Set(step.dependencies).size !== step.dependencies.length ||
      step.dependencies.some((id) => !ids.has(id)) ||
      (index > 0 && !step.dependencies.includes(p.steps[index - 1]!.id)) ||
      !wire.authorizedTools.some(
        (t) =>
          t.name === step.tool &&
          t.version === step.version &&
          t.manifestSha256 === registry.lookup(step.tool, step.version).fingerprint,
      )
    )
      throw new PlanningError("PLAN_INVALID");
    ids.add(step.id);
    const registered = registry.lookup(step.tool, step.version),
      input = stepInput(step);
    try {
      registry.validate(registered, "input", input);
    } catch {
      throw new PlanningError("PLAN_INVALID");
    }
    const current = simulated
      .toSnapshot()
      .tracks.flatMap((t) => t.clips)
      .find((c) => c.id === step.clipId);
    if (
      !current?.sourceId ||
      current.kind !== "video" ||
      !p.selectedMedia.includes(current.sourceId)
    )
      throw new PlanningError("PLAN_INVALID");
    const stable = (label: string) =>
      createUuidV7(
        0,
        createHash("sha256")
          .update(p.sourceSha256 + step.id + label)
          .digest()
          .subarray(0, 10),
      );
    if (step.tool === "editing.remove-ranges") {
      const assetId = current.sourceId;
      requireSilenceEvidence(step, assetId, wire);
      try {
        // The limits the tool checks beyond its schema, so a bad plan costs no tool attempt.
        validateEditingParameters("remove_ranges", input);
      } catch {
        throw new PlanningError("PLAN_INVALID");
      }
      if (
        step.ranges.some(
          (r) =>
            !p.segments.some(
              (v) =>
                v.assetId === assetId &&
                BigInt(v.startUs) <= BigInt(r.startUs) &&
                BigInt(v.endUs) >= BigInt(r.endUs),
            ),
        )
      )
        throw new PlanningError("PLAN_INVALID");
      const ranges = step.ranges.map((r) => ({
        startUs: BigInt(r.startUs),
        endUs: BigInt(r.endUs),
        source: r.source,
      }));
      let command;
      try {
        command = proposeRangeRemoval(simulated, {
          commandId: stable("command"),
          clipId: step.clipId,
          ranges,
          words: null,
          paddingUs: 0n,
          minimumClipUs: BigInt(step.minimumClipUs),
          identify: stable,
        });
        simulated = applyCommand(simulated, command).timeline;
      } catch {
        throw new PlanningError("PLAN_INVALID");
      }
      if (command.type !== "RemoveRanges") throw new PlanningError("PLAN_INVALID");
      const { removals: cuts, skipped } = command.payload,
        toSource = BigInt(current.inPoint) - BigInt(current.timelineStartUs);
      if (
        hasSilentCut(
          cuts.map((c) => ({
            startUs: BigInt(c.startUs) + toSource,
            endUs: BigInt(c.endUs) + toSource,
          })),
          assetId,
          wire,
        )
      )
        throw new SilenceRemovalRefused("silence_unqualified");
      // A range that the tool would skip is a plan error, not a silent difference.
      if (skipped.length) throw new PlanningError("PLAN_INVALID");
      requestedUs += covered(ranges);
      cutCount += cuts.length;
      rippled = true;
      continue;
    }
    // Trim and split times use the original timeline, which a removal has already shifted.
    if (rippled) throw new PlanningError("PLAN_INVALID");
    const start = step.tool === "editing.trim-video" ? BigInt(step.startUs) : BigInt(step.atUs);
    const end = step.tool === "editing.trim-video" ? BigInt(step.endUs) : start;
    if (
      snapToFrame(start, rate) !== start ||
      snapToFrame(end, rate) !== end ||
      (step.tool === "editing.trim-video"
        ? step.atUs !== "0"
        : step.startUs !== "0" || step.endUs !== "0")
    )
      throw new PlanningError("PLAN_INVALID");
    const sourceStart = BigInt(current.inPoint) + start - BigInt(current.timelineStartUs),
      sourceEnd = BigInt(current.inPoint) + end - BigInt(current.timelineStartUs);
    if (
      !p.segments.some(
        (v) =>
          v.assetId === current.sourceId &&
          BigInt(v.startUs) <= sourceStart &&
          BigInt(v.endUs) >= sourceEnd,
      )
    )
      throw new PlanningError("PLAN_INVALID");
    try {
      const command =
        step.tool === "editing.trim-video"
          ? TrimClip(stable("command"), s.id, {
              clipId: step.clipId,
              startUs: step.startUs,
              endUs: step.endUs,
            })
          : SplitClip(stable("command"), s.id, {
              clipId: step.clipId,
              atUs: step.atUs,
              rightClipId: stable("right"),
              rightEffectIds: current.effects.map((e) => stable(e.id)),
            });
      simulated = applyCommand(simulated, command).timeline;
    } catch {
      throw new PlanningError("PLAN_INVALID");
    }
  }
  // The promised duration has to be the real one. Frame snapping makes a cut shorter than its
  // ranges by up to one frame at the start and one step of the rate's exact grid at the end, so
  // the range of honest promises runs from the requested duration to the simulated one. Either
  // may be off by a frame per cut, because the model may round its own sum.
  const promised = BigInt(p.targetDurationUs),
    rounding = frameTime(BigInt(cutCount), rate);
  if (
    promised < original.composition.durationUs - requestedUs - rounding ||
    promised > simulated.composition.durationUs + rounding
  )
    throw new PlanningError("PLAN_INVALID");
  return p;
}
export type AgentRenderProof = RenderValidationV1;
export interface AgentRenderRequest {
  runId: string;
  receiptId: string;
  actorId: string;
  projectId: string;
  timeline: Timeline;
}
/** Trusted orchestration port, not an advertised model tool. No CLI, storage
 * key, filter, URL or extra permission is accepted from a model. */
export interface AgentRenderPort {
  /** Requests the render. `db` is the admission transaction, which holds the run, the membership and
   * the timeline. A port that writes the job itself writes it there, so an aborted admission leaves no
   * job. After that transaction every statement on `db` is refused. */
  start(
    input: AgentRenderRequest,
    signal: AbortSignal,
    db: TransactionSql,
  ): Promise<{ jobId: string }>;
  /** Puts the job that `start` stored on the queue. The loop calls it only after the commit, and again
   * while it waits, because a worker can be lost in between. Left out by a port whose `start` does both. */
  publish?(jobId: string): Promise<void>;
  reconcile(input: AgentRenderRequest, signal: AbortSignal): Promise<{ jobId: string } | null>;
  inspect(
    projectId: string,
    jobId: string,
    signal: AbortSignal,
  ): Promise<
    { status: "pending" } | { status: "failed" } | { status: "completed"; proof: AgentRenderProof }
  >;
  /** Cancels the render of an ended run within a limit of its own. It may return while another worker is
   * at the same cancellation; the cleanup of the consumer repeats one that did not succeed. */
  cancel(runId: string, projectId: string, jobId: string | null, generation: number): Promise<void>;
}
export function validateRenderProof(
  proof: AgentRenderProof,
  timeline: Timeline,
  jobId: string,
): void {
  if (!RenderValidationV1Schema.safeParse(proof).success) throw new PlanningError("OUTPUT_INVALID");
  const s = timeline.toSnapshot(),
    num = BigInt(s.composition.frameRate.numerator),
    den = BigInt(s.composition.frameRate.denominator);
  // The renderer's count: frames whose rounded clock lies before the end. A plain ceiling adds a
  // frame wherever the end was rounded up, as every third frame time at 24, 30 and 60 fps is.
  const unit = 2_000_000n * den,
    frames = ((2n * BigInt(s.composition.durationUs) - 1n) * num + unit - 1n) / unit;
  const duration = (frames * 1_000_000n * den + num / 2n) / num;
  // An agent run requests no profile, and the API renders those as final.
  const output = renderDimensions(s.composition, "final");
  if (
    proof.schemaVersion !== "1.0.0" ||
    proof.jobId !== jobId ||
    proof.timelineSha256 !== contentHash(s) ||
    !/^[a-f0-9]{64}$/.test(proof.artifactSha256) ||
    proof.validation !== "render_worker_ffprobe_v1" ||
    proof.videoCodec !== "h264" ||
    (proof.audioPresent ? proof.audioCodec !== "aac" : proof.audioCodec !== null) ||
    proof.width !== output.width ||
    proof.height !== output.height ||
    String(proof.videoFrames) !== String(frames) ||
    proof.durationUs !== String(duration) ||
    proof.frameRate.numerator !== String(num) ||
    proof.frameRate.denominator !== String(den)
  )
    throw new PlanningError("OUTPUT_INVALID");
}
