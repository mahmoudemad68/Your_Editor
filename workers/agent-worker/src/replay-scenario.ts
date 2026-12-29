import { contentHash } from "@editagent/tool-sdk";
import {
  EditPlanSchema,
  HighlightScoresV1Schema,
  type EditPlanV1,
  type EditPlanV1_2,
  type HighlightScoresV1,
} from "@editagent/schemas";
import {
  ReplayProvider,
  ProviderError,
  checkedCapabilities,
  requestHash,
  stepInput,
  protocolToolName,
  type LanguageModel,
  type ModelRequest,
  type ProviderCapabilities,
  type ModelReply,
  assertControlledReplayPermit,
  type ControlledReplayPermit,
  type TimedStep,
} from "@editagent/agent-core";

const refuse = async (_r: ModelRequest, _s: AbortSignal): Promise<ModelReply> => {
  throw new ProviderError("unsupported_mode");
};
function replayCapabilities(
  capabilities: ProviderCapabilities,
  permit: ControlledReplayPermit,
): ProviderCapabilities {
  assertControlledReplayPermit(permit);
  const checked = checkedCapabilities(capabilities);
  if (checked.provider !== "replay" || checked.evidence !== "synthetic_replay")
    throw new ProviderError("invalid_request");
  return checked;
}

/** Explicit deterministic fixture, not language understanding. The approved
 * isolated runner supplies a fixed grounded plan, never a production request. */
export class ControlledReplayScenario implements LanguageModel {
  readonly capabilities: ProviderCapabilities;
  private readonly plan: EditPlanV1 | EditPlanV1_2;
  constructor(capabilities: ProviderCapabilities, plan: unknown, permit: ControlledReplayPermit) {
    this.capabilities = replayCapabilities(capabilities, permit);
    const parsed = EditPlanSchema.safeParse(plan);
    // Highlight and short-form runs (plans 1.1.0 and 1.3.0) need scores, which this fixture does
    // not supply. ShortFormCassette plays a short-form run. A revision (1.4.0) asks for a reading.
    if (
      !parsed.success ||
      parsed.data.schemaVersion === "1.1.0" ||
      parsed.data.schemaVersion === "1.3.0" ||
      parsed.data.schemaVersion === "1.4.0"
    )
      throw new ProviderError("invalid_request");
    this.plan = parsed.data;
  }
  readonly chat = refuse;
  readonly vision = refuse;
  async structured(r: ModelRequest, s: AbortSignal): Promise<ModelReply> {
    return this.reply("structured", r, s);
  }
  async tools(r: ModelRequest, s: AbortSignal): Promise<ModelReply> {
    return this.reply("tools", r, s);
  }
  private reply(
    mode: "structured" | "tools",
    r: ModelRequest,
    s: AbortSignal,
  ): Promise<ModelReply> {
    const envelope = JSON.parse(r.messages.at(-1)!.content) as {
      trustedRuntime: { plannedStep: TimedStep | null };
    };
    const proposed = envelope.trustedRuntime.plannedStep;
    const step = mode === "tools" ? this.plan.steps.find((t) => t.id === proposed?.id) : null;
    if (mode === "tools" && (!step || contentHash(step) !== contentHash(proposed)))
      throw new ProviderError("invalid_request");
    return new ReplayProvider(this.capabilities, [
      {
        mode,
        requestSha256: requestHash(mode, r),
        reply: {
          text: null,
          structured: mode === "structured" ? this.plan : null,
          calls: step
            ? [
                {
                  idSha256: contentHash({ fixtureStep: step.id }),
                  name: protocolToolName(step.tool),
                  arguments: stepInput(step),
                },
              ]
            : [],
        },
        syntheticUsage: { inputTokens: 17, outputTokens: 23 },
      },
    ])[mode](r, s);
  }
}

type Score = HighlightScoresV1["scores"][number];
/** The replies of one short-form run (US-321). See tests/fixtures/podcast/README.md. */
export interface ShortFormCassetteData {
  /** `shortFormRequestHash` of the one reading request that this cassette answers. */
  readonly reading: { readonly requestSha256: string; readonly reply: unknown };
  /** Scores by sentence. The numbers of the units come from the request. */
  readonly scores: readonly (Omit<Score, "unit"> & { readonly text: string })[];
}
/** The deadline is different in every run and says nothing about the question. */
export const shortFormRequestHash = (request: ModelRequest): string =>
  requestHash("structured", { ...request, deadlineAtMs: 0 });

const MIN_OVERLAP = 0.6;
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Share of common words, 1 for the same words. The speech model may hear one word differently on
 * another processor, and that must not need another cassette. */
function overlap(a: readonly string[], b: readonly string[]): number {
  const left = [...b];
  let common = 0;
  for (const word of a) {
    const at = left.indexOf(word);
    if (at < 0) continue;
    left.splice(at, 1);
    common++;
  }
  return (2 * common) / Math.max(1, a.length + b.length);
}
/** Plays a cassette. A question that it does not answer ends the run: the reading request has to be
 * the recorded one, and every unit has to be a recorded sentence. */
export class ShortFormCassette implements LanguageModel {
  readonly capabilities: ProviderCapabilities;
  readonly chat = refuse;
  readonly vision = refuse;
  readonly tools = refuse;
  constructor(
    capabilities: ProviderCapabilities,
    private readonly cassette: ShortFormCassetteData,
    permit: ControlledReplayPermit,
  ) {
    this.capabilities = replayCapabilities(capabilities, permit);
    if (
      !/^[a-f0-9]{64}$/.test(cassette?.reading?.requestSha256) ||
      !Array.isArray(cassette.scores) ||
      cassette.scores.some((s) => typeof s?.text !== "string" || !wordsOf(s.text).length) ||
      !HighlightScoresV1Schema.safeParse({
        scores: cassette.scores.map(({ text: _text, ...score }, unit) => ({ unit, ...score })),
      }).success
    )
      throw new ProviderError("invalid_request");
  }
  async structured(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    return new ReplayProvider(this.capabilities, [
      {
        mode: "structured",
        requestSha256: requestHash("structured", request),
        reply: { text: null, structured: this.answer(request), calls: [] },
        syntheticUsage: { inputTokens: 17, outputTokens: 23 },
      },
    ]).structured(request, signal);
  }
  private answer(request: ModelRequest): unknown {
    const message = JSON.parse(request.messages.at(-1)!.content) as {
      task?: string;
      untrustedData?: { units?: { unit: number; text: string }[] };
    };
    if (
      message.task === "read_short_form_request" &&
      shortFormRequestHash(request) === this.cassette.reading.requestSha256
    )
      return this.cassette.reading.reply;
    if (message.task === "score_highlight_units" && message.untrustedData?.units)
      return { scores: message.untrustedData.units.map((unit) => this.score(unit)) };
    throw new ProviderError("invalid_request");
  }
  private score({ unit, text }: { unit: number; text: string }): Score {
    const heard = wordsOf(text),
      [best] = this.cassette.scores
        .map((recorded) => ({ recorded, common: overlap(heard, wordsOf(recorded.text)) }))
        .sort((a, b) => b.common - a.common);
    if (!best || best.common < MIN_OVERLAP) throw new ProviderError("invalid_request");
    const { text: _text, ...score } = best.recorded;
    return { unit, ...score };
  }
}
