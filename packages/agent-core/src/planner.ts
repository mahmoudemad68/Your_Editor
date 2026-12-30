/** The planner that an operator can turn on: which model, where it is, what it costs and what a run
 * may spend. Nothing here reads the environment, a request or a stored value. */
import type { PlannerModel, PlannerSettings } from "@editagent/shared";
import { contentHash } from "@editagent/tool-sdk";
import {
  ProviderBudget,
  ProviderError,
  checkedCapabilities,
  type LanguageModel,
  type ProviderCapabilities,
} from "./provider.js";
import { AnthropicProvider, type ProviderTransportPolicy } from "./provider-http.js";
import {
  assertControlledReplayPermit,
  issueConfiguredPlannerPermit,
  type ConfiguredPlannerPermit,
  type ControlledReplayPermit,
} from "./qualification.js";

/** Standard prices in micro-dollars per million tokens. A new price is a new version, and so a new
 * profile: an open run stops instead of continuing at another price. */
export const plannerPricing = {
  "claude-sonnet-5-5": {
    version: "anthropic-list-2026-12-30",
    source: "https://platform.claude.com/docs/en/about-claude/pricing",
    retrievedOn: "2026-12-30",
    inputMicrosPerMillionTokens: 2_000_000,
    outputMicrosPerMillionTokens: 10_000_000,
    cacheReadMicrosPerMillionTokens: 100_000,
    /** The five-minute cache. No request asks for a cache, so neither rate is expected to apply. */
    cacheWriteMicrosPerMillionTokens: 2_500_000,
  },
} as const satisfies Record<
  PlannerModel,
  Omit<NonNullable<ProviderCapabilities["pricing"]>, "provenance"> & {
    readonly source: string;
    readonly retrievedOn: string;
  }
>;

/** The one place that a planner may send a request to. The subnets are those that Anthropic publishes
 * for its API (https://platform.claude.com/docs/en/api/ip-addresses, 2026-12-30). */
export const PLANNER_ENDPOINT = Object.freeze({
  endpoint: "https://api.anthropic.com/v1",
  allowedOrigins: Object.freeze(["https://api.anthropic.com"]),
  allowedAddresses: Object.freeze(["160.79.104.0/23", "153.61.224.0/22", "2607:6bc0::/48"]),
});
/** Bounds of one call. They are the same for the offline transport of the tests. */
export const PLANNER_TRANSPORT = Object.freeze({
  timeoutMs: 60_000,
  maxAttempts: 3 as const,
  minIntervalMs: 0,
  maxResponseBytes: 262_144,
  // Every reply is a small closed object. Thinking would take its tokens from the same limit.
  anthropic: Object.freeze({ thinking: "between_tools", effort: "medium" } as const),
});

export interface PlannerLimits {
  readonly reservedTokens: number;
  readonly reservedCostMicros: number;
}
export interface ConfiguredPlanner {
  readonly capabilities: ProviderCapabilities;
  readonly profileSha256: string;
  readonly limits: PlannerLimits;
  readonly permit: ConfiguredPlannerPermit;
}
function planner(
  settings: PlannerSettings,
  evidence: "operator_declared_unqualified" | "offline_http_fixture",
): ConfiguredPlanner {
  const { source: _source, retrievedOn: _retrievedOn, ...rates } = plannerPricing[settings.model],
    capabilities = checkedCapabilities({
      schemaVersion: "1.0.0",
      provider: settings.provider,
      modelId: settings.model,
      // The provider gives this model no other version than its name.
      modelVersion: settings.model,
      // What a run may use of the window of the model, which is larger.
      contextWindow: 262_144,
      maxOutputTokens: 4096,
      modes: ["structured", "tools"],
      tokenizer: { kind: "conservative_utf8_bytes", version: "1" },
      evidence,
      configurationVersion: "anthropic-planner-v1",
      pricing: { ...rates, provenance: "operator_declared" },
    }),
    profileSha256 = contentHash(capabilities);
  return Object.freeze({
    capabilities,
    profileSha256,
    limits: Object.freeze({
      reservedTokens: settings.maxTokensPerRun,
      reservedCostMicros: settings.maxCostMicrosPerRun,
    }),
    permit: issueConfiguredPlannerPermit(profileSha256),
  });
}
/** The API admits runs with it, and the agent worker drives them. Both build it from the same
 * settings. Other settings give another profile, and then the worker refuses the run. */
export const configuredPlanner = (settings: PlannerSettings): ConfiguredPlanner =>
  planner(settings, "operator_declared_unqualified");
/** The same planner for a server on the loopback interface. Its profile says so, so no run of it can
 * reach the provider, and no run of a configured planner can use such a server. */
export function offlinePlanner(
  settings: PlannerSettings,
  permit: ControlledReplayPermit,
): ConfiguredPlanner {
  assertControlledReplayPermit(permit);
  return planner(settings, "offline_http_fixture");
}
/** The model of one run, with a budget of its own. The budget counts what this process sends. The
 * ledger of the run counts what every process sent. */
export function plannerModel(
  { capabilities, limits }: ConfiguredPlanner,
  secret: () => string,
  /** Tests only, and never used by a configured planner. */
  offline?: Pick<ProviderTransportPolicy, "endpoint" | "allowedOrigins" | "allowedAddresses">,
  /** Trusted composition only. The smoke test passes 1, so a retryable answer ends it as well. */
  maxAttempts: 1 | typeof PLANNER_TRANSPORT.maxAttempts = PLANNER_TRANSPORT.maxAttempts,
): LanguageModel {
  const target = capabilities.evidence === "offline_http_fixture" ? offline : PLANNER_ENDPOINT;
  // The adapter takes plain HTTP for the loopback interface only, so this is a server of a test.
  if (!target || (target === offline && !target.endpoint.startsWith("http://")))
    throw new ProviderError("endpoint_denied");
  return new AnthropicProvider(
    capabilities,
    { ...PLANNER_TRANSPORT, ...target, maxAttempts, secret },
    new ProviderBudget({
      tokens: limits.reservedTokens,
      costMicros: limits.reservedCostMicros,
      calls: 24,
    }),
  );
}
