/** Who proposes the edit. The fixture planner is the default and needs no network or key. A live
 * model runs only when EVALUATION_PLANNER=live and its whole configuration are in the environment.
 *
 * A planner is { info, structured(request, signal, binding) }. `info` goes into the report. */
import { isIP } from "node:net";
import { URL } from "node:url";
import {
  ProviderBudget,
  ReplayProvider,
  configuredHttpProvider,
  requestHash,
} from "../../../packages/agent-core/dist/index.js";
import { contentHash } from "../../../packages/tool-sdk/dist/index.js";

const info = (kind, capabilities, description) =>
  Object.freeze({
    kind,
    provider: capabilities.provider,
    modelId: capabilities.modelId,
    modelVersion: capabilities.modelVersion,
    configurationVersion: capabilities.configurationVersion,
    evidence: capabilities.evidence,
    description,
  });

/** Binds a hand-written plan of the suite to the run's own timeline and context. */
export function bindFixturePlan(plan, { snapshot, context }) {
  const source = snapshot.sources[0],
    clip = snapshot.tracks[0].clips[0];
  return {
    schemaVersion: "1.0.0",
    projectId: snapshot.projectId,
    timelineId: snapshot.id,
    sourceSha256: contentHash(snapshot),
    coordinateSystem: "original_timeline_microseconds",
    goals: plan.goals,
    targetDurationUs: snapshot.composition.durationUs,
    selectedMedia: [source.id],
    segments: [{ assetId: source.id, startUs: clip.inPoint, endUs: clip.outPoint }],
    steps: plan.steps.map((step, index) => ({
      id: step.id,
      tool: step.tool,
      version: "1.0.0",
      dependencies: index ? [plan.steps[index - 1].id] : [],
      clipId: clip.id,
      startUs: step.startUs ?? "0",
      endUs: step.endUs ?? "0",
      atUs: step.atUs ?? "0",
    })),
    provenance: {
      contextSha256: context.sha256,
      promptId: context.summary.promptId,
      promptVersion: context.summary.promptVersion,
      templateHash: context.summary.templateHash,
      dataAuthority: "untrusted_model_proposal",
    },
    stopCriteria: { afterSteps: plan.steps.length, render: true, validateOutput: true },
  };
}
export function fixturePlanner(suite) {
  const capabilities = {
    schemaVersion: "1.0.0",
    provider: "replay",
    modelId: "fixture-planner",
    modelVersion: `${suite.id}/${suite.version}`,
    contextWindow: 262144,
    maxOutputTokens: 4096,
    modes: ["structured"],
    tokenizer: { kind: "conservative_utf8_bytes", version: "1" },
    evidence: "synthetic_replay",
    configurationVersion: "fixture-planner-v1",
    pricing: null,
  };
  return {
    info: info("fixture", capabilities, "Fixed, hand-written plans from the suite file."),
    capabilities,
    structured: (request, signal, binding) =>
      new ReplayProvider(capabilities, [
        {
          mode: "structured",
          requestSha256: requestHash("structured", request),
          reply: { text: null, calls: [], structured: bindFixturePlan(binding.plan, binding) },
          // No model ran, so there is no token count to report.
          syntheticUsage: { inputTokens: null, outputTokens: null },
        },
      ]).structured(request, signal),
  };
}

const prefix = "EVALUATION_LLM_";
/** Errors name the variable and never repeat its value. */
function livePlanner(env) {
  const text = (name) => {
      const value = env[prefix + name]?.trim();
      if (!value) throw new Error(`EVALUATION_PLANNER=live needs ${prefix}${name}`);
      return value;
    },
    count = (name) => {
      const value = text(name);
      if (!/^[1-9][0-9]{0,11}$/.test(value))
        throw new Error(`${prefix}${name} must be a positive integer`);
      return Number(value);
    };
  const provider = text("PROVIDER");
  if (!["openai-compatible", "anthropic"].includes(provider))
    throw new Error(`${prefix}PROVIDER must be openai-compatible or anthropic`);
  let origin;
  try {
    origin = new URL(text("ENDPOINT")).origin;
  } catch {
    throw new Error(`${prefix}ENDPOINT must be a URL`);
  }
  const addresses = text("ALLOWED_ADDRESSES")
    .split(",")
    .map((a) => a.trim());
  if (addresses.some((a) => !isIP(a)))
    throw new Error(`${prefix}ALLOWED_ADDRESSES must be literal IP addresses`);
  const key = text("API_KEY");
  // FFprobe and other child processes inherit this environment. They never need the key.
  delete env[`${prefix}API_KEY`];
  const capabilities = {
    schemaVersion: "1.0.0",
    provider,
    modelId: text("MODEL_ID"),
    modelVersion: text("MODEL_VERSION"),
    contextWindow: count("CONTEXT_WINDOW"),
    maxOutputTokens: count("MAX_OUTPUT_TOKENS"),
    modes: ["structured"],
    tokenizer: { kind: "conservative_utf8_bytes", version: "1" },
    evidence: "operator_declared_unqualified",
    configurationVersion: "evaluation-live-v1",
    pricing: {
      version: text("PRICING_VERSION"),
      provenance: "operator_declared",
      inputMicrosPerMillionTokens: count("INPUT_MICROS_PER_MILLION_TOKENS"),
      outputMicrosPerMillionTokens: count("OUTPUT_MICROS_PER_MILLION_TOKENS"),
    },
  };
  let model;
  try {
    model = configuredHttpProvider(
      {
        capabilities,
        transport: {
          endpoint: text("ENDPOINT"),
          allowedOrigins: [origin],
          allowedAddresses: addresses,
          secret: () => key,
          timeoutMs: 60000,
          maxAttempts: 3,
          minIntervalMs: 1000,
          maxResponseBytes: 1048576,
        },
      },
      new ProviderBudget({
        tokens: count("BUDGET_TOKENS"),
        costMicros: count("BUDGET_COST_MICROS"),
        calls: 32,
      }),
    );
  } catch (error) {
    throw new Error(`The live planner configuration was refused (${error.message})`, {
      cause: error,
    });
  }
  return {
    info: info("live", capabilities, "Live model configured through the environment."),
    capabilities,
    structured: (request, signal) => model.structured(request, signal),
  };
}

export function createPlanner(env, suite) {
  const kind = env.EVALUATION_PLANNER?.trim() || "fixture";
  if (kind === "fixture") return fixturePlanner(suite);
  if (kind === "live") return livePlanner(env);
  throw new Error("EVALUATION_PLANNER must be fixture or live");
}
