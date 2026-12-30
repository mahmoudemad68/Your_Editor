import {
  parseTelemetryConfig,
  parseWebConfig,
  type EnvSource,
  type TelemetryConfig,
  type WebConfig,
} from "@editagent/shared";

export type { WebConfig };
export { ConfigurationError } from "@editagent/shared";

export const DEMO_MODE_ENV = "EDITAGENT_DEMO_MODE";
export type ServerEnv = EnvSource;

/** Only expose the server-side demo flag to workspace composition. */
export function loadDemoModeEnv(): ServerEnv {
  return { [DEMO_MODE_ENV]: process.env[DEMO_MODE_ENV] };
}

/** Process boundary for web configuration. The web process has no database credentials. */
export function loadWebConfig(env: EnvSource = process.env): WebConfig {
  return parseWebConfig(env);
}

/** Optional tracing and metrics. Everything stays off until an endpoint or a port is set. */
export function loadTelemetryConfig(env: EnvSource = process.env): TelemetryConfig {
  return parseTelemetryConfig("web", env);
}
