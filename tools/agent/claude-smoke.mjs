/**
 * One real call to the Claude API through the adapter, the profile and the limits of the configured
 * planner. A person runs it by hand to see that the key, the endpoint and the request shape work.
 * CI never runs it, and it says nothing about the quality of a plan.
 *
 *   node tools/agent/claude-smoke.mjs --key-file /absolute/path/of/the/key
 *
 * The key is read from its file and goes only into the header of that request. The output is one
 * line of JSON: the model, the stop reason, the token counts and their price. It costs less than
 * 0.05 USD in every case: the budget of the adapter refuses an attempt that could cost more.
 */
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { AbortController } = globalThis;
const require = createRequire(
  path.resolve(import.meta.dirname, "../../packages/agent-core/package.json"),
);
const {
  configuredPlanner,
  plannerModel,
  readPlannerKey,
  usagePrice,
  ProviderError,
} = require("./dist/index.js");
const { revisionReadingJsonSchema, RevisionReadingSchema } = require("@editagent/schemas");
const { PlannerConfigurationError, parsePlannerSettings } = require("@editagent/shared");

/** 0.05 USD in micro-dollars, for all attempts together. */
export const COST_CAP_MICROS = 50_000;
const MAX_OUTPUT_TOKENS = 256;
/** The adapter takes only this reason for a structured reply. The others reach us as an error. */
const STOP_REASONS = { truncated: "max_tokens", refused: "refusal" };

export const smokeSettings = () =>
  parsePlannerSettings("Smoke test", {
    EDITAGENT_PLANNER_PROVIDER: "anthropic",
    EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: "50000",
    EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: String(COST_CAP_MICROS),
  });

const counts = (capabilities, usage) => ({
  usage: {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadInputTokens: usage.cacheReadInputTokens ?? 0,
    cacheWriteInputTokens: usage.cacheWriteInputTokens ?? 0,
  },
  // Without counts from the provider there is no price to state.
  costUsd: usage.inputTokens === null ? null : usagePrice(capabilities, usage) / 1_000_000,
});

/** One structured request with the schema of a revision. Returns only what may be printed. */
export async function smoke(model, signal = new AbortController().signal) {
  const { capabilities } = model;
  const request = {
    messages: [
      {
        role: "system",
        content:
          "Return only the requested structured object: which single change does the message ask for in a video?",
      },
      { role: "user", content: "Remove the part about the coffee machine" },
    ],
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    deadlineAtMs: Date.now() + 60_000,
    format: { name: "revision_reading_v1", schema: revisionReadingJsonSchema },
  };
  try {
    const { structured, receipt } = await model.structured(request, signal);
    return {
      ok: RevisionReadingSchema.safeParse(structured).success,
      model: receipt.modelId,
      stopReason: "end_turn",
      ...counts(capabilities, receipt.usage),
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return {
      ok: false,
      model: capabilities.modelId,
      stopReason: STOP_REASONS[error.code] ?? null,
      failure: error.code,
      ...(error.receipt ? counts(capabilities, error.receipt.usage) : {}),
    };
  }
}

async function main() {
  const { values } = parseArgs({ options: { "key-file": { type: "string" } } });
  if (!values["key-file"] || !path.isAbsolute(values["key-file"]))
    throw new PlannerConfigurationError(
      "Smoke test",
      "Usage: node tools/agent/claude-smoke.mjs --key-file <absolute path>",
    );
  const key = readPlannerKey(values["key-file"]);
  const result = await smoke(plannerModel(configuredPlanner(smokeSettings()), () => key));
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    // Any other error could hold what somebody typed in place of the path.
    process.stderr.write(
      `${error instanceof PlannerConfigurationError ? error.message : "claude_smoke_failed"}\n`,
    );
    process.exitCode = 1;
  });
