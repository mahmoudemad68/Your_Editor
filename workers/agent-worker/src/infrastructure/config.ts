import {
  ConfigurationError,
  PlannerConfigurationError,
  parseAgentWorkerConfig,
  parseTelemetryConfig,
  type AgentWorkerConfig,
  type EnvSource,
  type TelemetryConfig,
} from "@editagent/shared";
import {
  AGENT_RENDER_BUDGET_MS,
  checkedRenderBudget,
  createControlledReplayPermit,
} from "@editagent/agent-core";

export type { AgentWorkerConfig };
export { ConfigurationError } from "@editagent/shared";

/** Process boundary for agent-worker configuration. Reads the environment once. */
export function loadAgentWorkerConfig(env: EnvSource = process.env): AgentWorkerConfig {
  return parseAgentWorkerConfig(env);
}

/** Optional tracing and metrics. Everything stays off until an endpoint or a port is set. */
export function loadTelemetryConfig(env: EnvSource = process.env): TelemetryConfig {
  return parseTelemetryConfig("agent-worker", env);
}
/** Only the separately invoked isolated runner calls this loader. Normal main
 * never selects a planner from these flags. Keys/provider URLs are not read. */
export function loadControlledReplayConfig(env: EnvSource = process.env) {
  const permit = createControlledReplayPermit({
    nodeEnvironment: env.NODE_ENV,
    runtime: env.EDITAGENT_RUNTIME,
    qualification: env.EDITAGENT_REPLAY_QUALIFICATION,
  });
  if (!env.DATABASE_URL?.trim() || !env.REDIS_URL?.trim())
    throw new ConfigurationError(
      "agent-worker",
      "Isolated database and Redis configuration are required.",
    );
  return Object.freeze({
    permit,
    renderBudgetMs: renderBudget(env.EDITAGENT_AGENT_RENDER_BUDGET_MS),
    databaseUrl: env.DATABASE_URL.trim(),
    redisUrl: env.REDIS_URL.trim(),
  });
}
/** Whole milliseconds, one second to one hour. */
function renderBudget(value: string | undefined): number {
  if (!value?.trim()) return AGENT_RENDER_BUDGET_MS;
  try {
    return checkedRenderBudget(/^[0-9]{1,8}$/.test(value.trim()) ? Number(value) : Number.NaN);
  } catch {
    throw new ConfigurationError(
      "agent-worker",
      "EDITAGENT_AGENT_RENDER_BUDGET_MS must be a whole number of milliseconds from 1000 to 3600000.",
    );
  }
}
/** Fixed allowlisted diagnostics; never echo validation input or exception text. */
export function agentStartupMessage(error: unknown, env: EnvSource = process.env): string {
  // Its text is fixed and names no value.
  if (error instanceof PlannerConfigurationError) return error.message;
  if (!(error instanceof ConfigurationError)) return "agent_worker_start_failed";
  if (!env.DATABASE_URL?.trim())
    return "Agent worker configuration error. DATABASE_URL is required.";
  if (!env.REDIS_URL?.trim()) return "Agent worker configuration error. REDIS_URL is required.";
  return "Agent worker configuration error. Check the database and Redis settings.";
}
