import { z } from "zod";

export type EnvSource = {
  readonly [key: string]: string | undefined;
};

export class ConfigurationError extends Error {
  readonly processName: string;

  constructor(processName: string, message: string) {
    super(message);
    this.name = "ConfigurationError";
    this.processName = processName;
  }
}

/** A problem with the planner settings. Its message is fixed text and the names of variables, so a
 * process may print it as it is. */
export class PlannerConfigurationError extends ConfigurationError {}

export interface ApiObjectStorageConfig {
  readonly endpoint: string;
  readonly publicEndpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
  readonly presignTtlSeconds: number;
}

export interface ApiConfig {
  readonly databaseUrl: string;
  readonly databaseConnectTimeoutMs: number;
  readonly databaseStatementTimeoutMs: number;
  readonly redisUrl: string;
  readonly port: number;
  readonly host: string;
  readonly authJwtSecret: string;
  readonly authCookieSecure: boolean;
  readonly authClockSkewMs: number;
  readonly authPostCommitDelayMs: number;
  readonly authTrustedOrigins: readonly string[];
  readonly authTrustedProxies: readonly string[];
  readonly objectStorage: ApiObjectStorageConfig;
}

export interface WebConfig {
  readonly apiBaseUrl: string;
  readonly port: number;
  /** Origin of the storage endpoint the browser reaches. Without it, font previews are blocked. */
  readonly storageOrigin?: string;
}

export interface AgentWorkerConfig {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  /** Absent unless the operator turned the planner on. */
  readonly planner?: AgentWorkerPlannerConfig;
}

/** The models that a planner may use. Each one has a reviewed price, request shape and size in
 * `packages/agent-core/src/planner.ts`, so a new entry does not compile without them. */
export const PLANNER_MODELS = ["claude-sonnet-5-5"] as const;
export type PlannerModel = (typeof PLANNER_MODELS)[number];

/** The API and the agent worker need the same values: together they decide what a run is bound to. */
export interface PlannerSettings {
  readonly provider: "anthropic";
  readonly model: PlannerModel;
  /** The most that one run may reserve, with every retry of every call counted. */
  readonly maxTokensPerRun: number;
  readonly maxCostMicrosPerRun: number;
}

/** The planner of a running service. A run ends in a render, so the render catalog belongs to it. */
export interface ServicePlannerSettings extends PlannerSettings {
  readonly renderVersion: string;
}

export interface AgentWorkerPlannerConfig extends ServicePlannerSettings {
  /** The path of the key. The key itself is never in the environment. */
  readonly apiKeyFile: string;
}

export interface ObjectStorageConfig {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
}

export interface StorageWorkerConfig {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly objectStorage: ObjectStorageConfig;
}

export interface TelemetryConfig {
  readonly serviceName: string;
  /** OTLP/HTTP trace endpoint. Without it no span is recorded or sent. */
  readonly tracesUrl?: string;
  /** Internal Prometheus listener. Without it no metric is recorded. */
  readonly metrics?: { readonly host: string; readonly port: number };
}

const requiredMessage = (name: string, hint: string): string => `${name} is required. ${hint}`;

function requiredString(name: string, hint: string) {
  const message = requiredMessage(name, hint);
  return z
    .string({
      error: (issue) => (issue.input === undefined ? message : `${name} must be a string.`),
    })
    .min(1, { error: message });
}

function urlWithSchemes(name: string, schemes: readonly string[], hint: string) {
  const allowed = schemes.join(" or ");
  return requiredString(name, hint).refine(
    (value) => {
      try {
        const url = new URL(value);
        return schemes.includes(url.protocol) && url.hostname.length > 0;
      } catch {
        return false;
      }
    },
    { error: `${name} must be a valid ${allowed} URL with a host.` },
  );
}

const databaseUrl = () =>
  urlWithSchemes(
    "DATABASE_URL",
    ["postgres:", "postgresql:"],
    "Set it to a postgresql:// connection URL. The service cannot start without a database URL.",
  );

const redisUrl = () =>
  urlWithSchemes("REDIS_URL", ["redis:", "rediss:"], "Set it to a redis:// URL.");

const httpUrl = (name: string, hint: string) => urlWithSchemes(name, ["http:", "https:"], hint);

function portField(defaultPort: number) {
  return z
    .string()
    .optional()
    .refine(
      (value) => {
        if (value === undefined) {
          return true;
        }
        if (!/^[0-9]+$/.test(value)) {
          return false;
        }
        const parsed = Number(value);
        return parsed >= 1 && parsed <= 65535;
      },
      { error: "PORT must be an integer from 1 to 65535." },
    )
    .transform((value) => (value === undefined ? defaultPort : Number(value)));
}

function hostField() {
  return z
    .string()
    .optional()
    .refine((value) => value === undefined || value.trim().length > 0, {
      error: "HOST is set but empty. Remove it or provide a bind address.",
    })
    .transform((value) => (value === undefined ? "0.0.0.0" : value));
}

function optionalNonEmpty(name: string) {
  return z
    .string()
    .optional()
    .refine((value) => value === undefined || value.trim().length > 0, {
      error: `${name} is set but empty. Remove it or provide a non-empty value. Do not commit a real provider key.`,
    });
}

function optionalHttpUrl(name: string) {
  return optionalNonEmpty(name).refine(
    (value) => {
      if (value === undefined) {
        return true;
      }
      try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0;
      } catch {
        return false;
      }
    },
    { error: `${name} must be an http:// or https:// URL when it is set.` },
  );
}

/** Zero would mean "wait forever" to PostgreSQL and node-postgres, so it is refused. */
function databaseTimeoutMs(name: string, defaultMs: number) {
  return z
    .string()
    .optional()
    .refine(
      (value) =>
        value === undefined ||
        (/^[1-9][0-9]*$/.test(value) && Number(value) >= 100 && Number(value) <= 60_000),
      { error: `${name} must be a whole number of milliseconds from 100 through 60000.` },
    )
    .transform((value) => (value === undefined ? defaultMs : Number(value)));
}

function presignTtlSeconds() {
  return z
    .string()
    .optional()
    .refine(
      (value) => {
        if (value === undefined) {
          return true;
        }
        if (!/^[1-9][0-9]*$/.test(value)) {
          return false;
        }
        const parsed = Number(value);
        return parsed >= 60 && parsed <= 3600;
      },
      { error: "S3_PRESIGN_TTL_SECONDS must be an integer from 60 through 3600." },
    )
    .transform((value) => (value === undefined ? 900 : Number(value)));
}

const apiSchema = z
  .object({
    DATABASE_URL: databaseUrl(),
    DATABASE_CONNECT_TIMEOUT_MS: databaseTimeoutMs("DATABASE_CONNECT_TIMEOUT_MS", 2_000),
    DATABASE_STATEMENT_TIMEOUT_MS: databaseTimeoutMs("DATABASE_STATEMENT_TIMEOUT_MS", 4_000),
    REDIS_URL: redisUrl(),
    PORT: portField(3001),
    HOST: hostField(),
    S3_ENDPOINT: httpUrl(
      "S3_ENDPOINT",
      "Set it to the S3-compatible endpoint the API uses, for example http://minio:9000.",
    ),
    S3_PUBLIC_ENDPOINT: httpUrl(
      "S3_PUBLIC_ENDPOINT",
      "Set it to the S3 endpoint the browser can reach, for example http://localhost:9000.",
    ),
    S3_BUCKET: requiredString("S3_BUCKET", "Set it to the private media bucket name."),
    S3_ACCESS_KEY_ID: requiredString(
      "S3_ACCESS_KEY_ID",
      "Set it to the object-storage access key. It stays on the API.",
    ),
    S3_SECRET_ACCESS_KEY: requiredString(
      "S3_SECRET_ACCESS_KEY",
      "Set it to the object-storage secret key. It stays on the API.",
    ),
    S3_REGION: requiredString(
      "S3_REGION",
      "Set it to the object-storage region, for example us-east-1.",
    ),
    S3_PRESIGN_TTL_SECONDS: presignTtlSeconds(),
    AUTH_JWT_SECRET: requiredString(
      "AUTH_JWT_SECRET",
      "Set it to a random signing secret of at least 32 characters. Do not reuse a password.",
    ).refine((value) => value.length >= 32, {
      error: "AUTH_JWT_SECRET must be at least 32 characters.",
    }),
    AUTH_COOKIE_SECURE: z.string().optional(),
    EDITAGENT_RUNTIME: z.string().optional(),
    AUTH_TRUSTED_ORIGINS: z.string().optional(),
    AUTH_TRUSTED_PROXIES: z.string().optional(),
    AUTH_POST_COMMIT_DELAY_MS: z
      .string()
      .optional()
      .refine((value) => value === undefined || /^[0-9]+$/.test(value), {
        error: "AUTH_POST_COMMIT_DELAY_MS must be a non-negative whole number of milliseconds.",
      }),
    AUTH_CLOCK_SKEW_MS: z
      .string()
      .optional()
      .refine(
        (value) => {
          if (value === undefined) {
            return true;
          }
          return /^-?[0-9]+$/.test(value);
        },
        { error: "AUTH_CLOCK_SKEW_MS must be a whole number of milliseconds." },
      )
      .refine(
        (value) => {
          if (value === undefined) {
            return true;
          }
          const parsed = Number(value);
          return parsed >= -86_400_000 && parsed <= 86_400_000;
        },
        {
          error: "AUTH_CLOCK_SKEW_MS must be from -86400000 through 86400000.",
        },
      ),
  })
  .superRefine((env, context) => {
    const runtime = env.EDITAGENT_RUNTIME ?? "development";
    if (runtime !== "development" && runtime !== "staging" && runtime !== "production") {
      context.addIssue({
        code: "custom",
        path: ["EDITAGENT_RUNTIME"],
        message: "EDITAGENT_RUNTIME must be development, staging, or production.",
      });
    }
    const secure = env.AUTH_COOKIE_SECURE === undefined ? true : env.AUTH_COOKIE_SECURE === "true";
    const skew = env.AUTH_CLOCK_SKEW_MS === undefined ? 0 : Number(env.AUTH_CLOCK_SKEW_MS);
    const delay =
      env.AUTH_POST_COMMIT_DELAY_MS === undefined ? 0 : Number(env.AUTH_POST_COMMIT_DELAY_MS);
    const origins = splitList(env.AUTH_TRUSTED_ORIGINS);
    if ((runtime === "staging" || runtime === "production") && origins.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_TRUSTED_ORIGINS"],
        message:
          "AUTH_TRUSTED_ORIGINS must list the HTTPS site origins allowed to submit sign-in when EDITAGENT_RUNTIME is staging or production.",
      });
    }
    if ((runtime === "staging" || runtime === "production") && delay !== 0) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_POST_COMMIT_DELAY_MS"],
        message: "AUTH_POST_COMMIT_DELAY_MS must be 0 outside development.",
      });
    }
    if ((runtime === "staging" || runtime === "production") && skew !== 0) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_CLOCK_SKEW_MS"],
        message: "AUTH_CLOCK_SKEW_MS must be 0 when EDITAGENT_RUNTIME is staging or production.",
      });
    }
    if ((runtime === "staging" || runtime === "production") && !secure) {
      context.addIssue({
        code: "custom",
        path: ["AUTH_COOKIE_SECURE"],
        message:
          "AUTH_COOKIE_SECURE must be true when EDITAGENT_RUNTIME is staging or production. Staging cannot send authentication cookies without the Secure attribute.",
      });
    }
  })
  .transform((env): ApiConfig => ({
    databaseUrl: env.DATABASE_URL,
    databaseConnectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS,
    databaseStatementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
    redisUrl: env.REDIS_URL,
    port: env.PORT,
    host: env.HOST,
    authJwtSecret: env.AUTH_JWT_SECRET,
    authCookieSecure:
      env.AUTH_COOKIE_SECURE === undefined ? true : env.AUTH_COOKIE_SECURE === "true",
    authClockSkewMs: env.AUTH_CLOCK_SKEW_MS === undefined ? 0 : Number(env.AUTH_CLOCK_SKEW_MS),
    authPostCommitDelayMs:
      env.AUTH_POST_COMMIT_DELAY_MS === undefined ? 0 : Number(env.AUTH_POST_COMMIT_DELAY_MS),
    authTrustedOrigins: splitList(env.AUTH_TRUSTED_ORIGINS),
    authTrustedProxies: splitList(env.AUTH_TRUSTED_PROXIES),
    objectStorage: {
      endpoint: env.S3_ENDPOINT,
      publicEndpoint: env.S3_PUBLIC_ENDPOINT,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      region: env.S3_REGION,
      presignTtlSeconds: env.S3_PRESIGN_TTL_SECONDS,
    },
  }));

const webSchema = z
  .object({
    API_BASE_URL: httpUrl(
      "API_BASE_URL",
      "Set it to the API base URL, for example http://api:3001.",
    ),
    PORT: portField(3000),
    S3_PUBLIC_ENDPOINT: optionalHttpUrl("S3_PUBLIC_ENDPOINT"),
  })
  .transform((env): WebConfig => ({
    apiBaseUrl: env.API_BASE_URL,
    port: env.PORT,
    ...(env.S3_PUBLIC_ENDPOINT === undefined
      ? {}
      : { storageOrigin: new URL(env.S3_PUBLIC_ENDPOINT).origin }),
  }));

const agentSchema = z
  .object({ DATABASE_URL: databaseUrl(), REDIS_URL: redisUrl() })
  .transform((env): AgentWorkerConfig => ({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
  }));

const storageWorkerSchema = z
  .object({
    DATABASE_URL: databaseUrl(),
    REDIS_URL: redisUrl(),
    S3_ENDPOINT: httpUrl(
      "S3_ENDPOINT",
      "Set it to the S3-compatible endpoint, for example http://minio:9000.",
    ),
    S3_BUCKET: requiredString("S3_BUCKET", "Set it to the development bucket name."),
    S3_ACCESS_KEY_ID: requiredString(
      "S3_ACCESS_KEY_ID",
      "Set it to the development object-storage access key.",
    ),
    S3_SECRET_ACCESS_KEY: requiredString(
      "S3_SECRET_ACCESS_KEY",
      "Set it to the development object-storage secret key.",
    ),
    S3_REGION: requiredString(
      "S3_REGION",
      "Set it to the development region, for example us-east-1.",
    ),
  })
  .transform((env): StorageWorkerConfig => ({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    objectStorage: {
      endpoint: env.S3_ENDPOINT,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      region: env.S3_REGION,
    },
  }));

/** Compose passes an unset variable as an empty string, so empty means unset here. */
const optionalValue = () =>
  z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = value?.trim();
      return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
    });

const PLANNER_VARIABLES = [
  "EDITAGENT_PLANNER_MODEL",
  "EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN",
  "EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN",
  "EDITAGENT_ANTHROPIC_API_KEY_FILE",
] as const;

function wholeNumber(name: string, minimum: number, maximum: number, fallback: number) {
  return optionalValue()
    .refine(
      (value) =>
        value === undefined ||
        (/^[1-9][0-9]{0,8}$/.test(value) && Number(value) >= minimum && Number(value) <= maximum),
      { error: `${name} must be a whole number from ${minimum} to ${maximum}.` },
    )
    .transform((value) => (value === undefined ? fallback : Number(value)));
}

/** No message repeats a value: somebody may put the key itself into one of these by mistake. The
 * bounds are those of a stored run configuration. */
const plannerSchema = z
  .object({
    EDITAGENT_PLANNER_PROVIDER: optionalValue().refine(
      (value) => value === undefined || value === "anthropic",
      { error: "EDITAGENT_PLANNER_PROVIDER must be anthropic, or unset for no planner." },
    ),
    EDITAGENT_PLANNER_MODEL: optionalValue()
      .refine((value) => value === undefined || PLANNER_MODELS.some((model) => model === value), {
        error: `EDITAGENT_PLANNER_MODEL must be one of: ${PLANNER_MODELS.join(", ")}.`,
      })
      .transform((value) => (value as PlannerModel | undefined) ?? PLANNER_MODELS[0]),
    EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: wholeNumber(
      "EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN",
      1024,
      2_000_000,
      400_000,
    ),
    EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: wholeNumber(
      "EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN",
      1,
      1_000_000,
      750_000,
    ),
  })
  .transform((env): PlannerSettings | undefined =>
    env.EDITAGENT_PLANNER_PROVIDER === undefined
      ? undefined
      : {
          provider: "anthropic",
          model: env.EDITAGENT_PLANNER_MODEL,
          maxTokensPerRun: env.EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN,
          maxCostMicrosPerRun: env.EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN,
        },
  );

const keyFileSchema = z.object({
  EDITAGENT_ANTHROPIC_API_KEY_FILE: optionalValue()
    .refine((value) => value !== undefined && value.length <= 4096 && value.startsWith("/"), {
      error:
        "EDITAGENT_ANTHROPIC_API_KEY_FILE must be the absolute path of the file that holds the key, not the key.",
    })
    .transform((value) => value!),
});
const plannerRenderSchema = z.object({
  EDITAGENT_RENDER_VERSION: optionalValue()
    .refine((value) => value !== undefined && /^[a-f0-9]{64}$/.test(value), {
      error:
        "EDITAGENT_RENDER_VERSION must be the render catalog SHA-256, the same for the API and the agent worker: a planner renders what it edits.",
    })
    .transform((value) => value!),
});

const telemetrySchema = z.object({
  OTEL_SDK_DISABLED: optionalValue(),
  OTEL_SERVICE_NAME: optionalValue().refine(
    (value) => value === undefined || /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value),
    { error: "OTEL_SERVICE_NAME must be a short service name." },
  ),
  OTEL_EXPORTER_OTLP_ENDPOINT: optionalValue().refine(isCollectorUrl, {
    error:
      "OTEL_EXPORTER_OTLP_ENDPOINT must be an http:// or https:// base URL without credentials or a query.",
  }),
  OTEL_EXPORTER_PROMETHEUS_HOST: optionalValue(),
  OTEL_EXPORTER_PROMETHEUS_PORT: optionalValue().refine(
    (value) =>
      value === undefined ||
      (/^[0-9]{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535),
    { error: "OTEL_EXPORTER_PROMETHEUS_PORT must be an integer from 1 to 65535." },
  ),
});

function isCollectorUrl(value: string | undefined): boolean {
  if (value === undefined) {
    return true;
  }
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname.length > 0 &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

function splitList(value: string | undefined): readonly string[] {
  if (value === undefined || value.trim().length === 0) {
    return [];
  }
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function parseProcessEnv<T>(
  processName: string,
  schema: z.ZodType<T>,
  env: EnvSource,
  Problem: typeof ConfigurationError = ConfigurationError,
): T {
  const result = schema.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const field = issue.path.length > 0 ? issue.path.map(String).join(".") : "environment";
      return `- ${field}: ${issue.message}`;
    });
    throw new Problem(
      processName,
      `${processName} configuration error. Fix the environment and restart.\n${lines.join("\n")}`,
    );
  }
  return result.data;
}

export function parseApiConfig(env: EnvSource): ApiConfig {
  return parseProcessEnv("API", apiSchema, env);
}

export function parseWebConfig(env: EnvSource): WebConfig {
  return parseProcessEnv("Web", webSchema, env);
}

export function parseAgentWorkerConfig(env: EnvSource): AgentWorkerConfig {
  const base = parseProcessEnv("Agent worker", agentSchema, env),
    planner = parseServicePlanner("Agent worker", env);
  if (planner === undefined) return base;
  const files = parseProcessEnv("Agent worker", keyFileSchema, env, PlannerConfigurationError);
  return { ...base, planner: { ...planner, apiKeyFile: files.EDITAGENT_ANTHROPIC_API_KEY_FILE } };
}

/** What the API and the agent worker both need for a planner. Both refuse to start without all of it,
 * so the API opens no paid run for a worker that these settings would stop. Only the worker reads
 * where the key is. */
export function parseServicePlanner(
  processName: string,
  env: EnvSource,
): ServicePlannerSettings | undefined {
  const planner = parsePlannerSettings(processName, env);
  if (planner === undefined) return undefined;
  const { EDITAGENT_RENDER_VERSION: renderVersion } = parseProcessEnv(
    processName,
    plannerRenderSchema,
    env,
    PlannerConfigurationError,
  );
  return { ...planner, renderVersion };
}

/** The planner, or undefined when nothing asks for one. A setting without the provider is half of a
 * configuration, so it is refused: the operator expects a planner that would not be there. */
export function parsePlannerSettings(
  processName: string,
  env: EnvSource,
): PlannerSettings | undefined {
  const settings = parseProcessEnv(processName, plannerSchema, env, PlannerConfigurationError),
    alone = PLANNER_VARIABLES.filter((name) => env[name]?.trim());
  if (settings === undefined && alone.length > 0)
    throw new PlannerConfigurationError(
      processName,
      `${processName} configuration error. ${alone.join(", ")} set without EDITAGENT_PLANNER_PROVIDER.`,
    );
  return settings;
}

export function parseMediaWorkerConfig(env: EnvSource): StorageWorkerConfig {
  return parseProcessEnv("Media worker", storageWorkerSchema, env);
}

export function parseRenderWorkerConfig(env: EnvSource): StorageWorkerConfig {
  return parseProcessEnv("Render worker", storageWorkerSchema, env);
}

/** The standard OpenTelemetry variables this repository supports. All of them are optional. */
export function parseTelemetryConfig(serviceName: string, env: EnvSource): TelemetryConfig {
  const values = parseProcessEnv("Telemetry", telemetrySchema, env);
  const base = { serviceName: values.OTEL_SERVICE_NAME ?? serviceName };
  if (values.OTEL_SDK_DISABLED?.toLowerCase() === "true") {
    return base;
  }
  const endpoint = values.OTEL_EXPORTER_OTLP_ENDPOINT;
  const port = values.OTEL_EXPORTER_PROMETHEUS_PORT;
  return {
    ...base,
    ...(endpoint === undefined ? {} : { tracesUrl: `${endpoint.replace(/\/+$/, "")}/v1/traces` }),
    ...(port === undefined
      ? {}
      : {
          metrics: {
            host: values.OTEL_EXPORTER_PROMETHEUS_HOST ?? "127.0.0.1",
            port: Number(port),
          },
        }),
  };
}
