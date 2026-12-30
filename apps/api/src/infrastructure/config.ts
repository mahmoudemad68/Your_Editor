import {
  ConfigurationError,
  parseApiConfig,
  parseServicePlanner,
  parseTelemetryConfig,
  parseValidationPolicy,
  type ValidationPolicy,
  type ApiConfig,
  type EnvSource,
  type ServicePlannerSettings,
  type TelemetryConfig,
} from "@editagent/shared";

export type { ApiConfig };
export { ConfigurationError };

export interface ApiRuntimeConfig extends ApiConfig {
  readonly renderVersion?: string;
  readonly mediaInspectQueue: string;
  readonly validationPolicy: ValidationPolicy;
  /** The planner that the agent worker has. The API never gets the key of the provider. */
  readonly planner?: ServicePlannerSettings;
}

/** Process boundary for API configuration. Reads the environment once. */
export function loadApiConfig(env: EnvSource = process.env): ApiRuntimeConfig {
  const renderVersion = env["EDITAGENT_RENDER_VERSION"];
  if (renderVersion && (renderVersion.length !== 64 || !/^[a-f0-9]{64}$/.test(renderVersion)))
    throw new ConfigurationError(
      "API",
      "EDITAGENT_RENDER_VERSION must be a render catalog SHA-256.",
    );
  const planner = parseServicePlanner("API", env);
  return {
    ...(planner ? { planner } : {}),
    ...(renderVersion ? { renderVersion } : {}),
    ...parseApiConfig(env),
    mediaInspectQueue: parseMediaInspectQueue(env),
    validationPolicy: parseValidationPolicy(env),
  };
}

/** Optional tracing and metrics. Everything stays off until an endpoint or a port is set. */
export function loadTelemetryConfig(env: EnvSource = process.env): TelemetryConfig {
  return parseTelemetryConfig("api", env);
}

function parseMediaInspectQueue(env: EnvSource): string {
  const configured = env["MEDIA_INSPECT_QUEUE"];
  const queueName = configured === undefined || configured.length === 0 ? "media" : configured;
  if (queueName.includes(":") || queueName !== queueName.trim() || queueName.length > 64) {
    throw new ConfigurationError(
      "API",
      "MEDIA_INSPECT_QUEUE must be a short name without a colon.",
    );
  }
  return queueName;
}
