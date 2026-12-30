import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ConfigurationError,
  PlannerConfigurationError,
  parseAgentWorkerConfig,
  parseApiConfig,
  parseMediaWorkerConfig,
  parsePlannerSettings,
  parseRenderWorkerConfig,
  parseServicePlanner,
  parseWebConfig,
} from "./config.js";

const databaseUrl = "postgresql://editagent:editagent-dev-password@postgres:5432/editagent";
const redisUrl = "redis://redis:6379/0";

const storageEnv = {
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  S3_ENDPOINT: "http://minio:9000",
  S3_BUCKET: "editagent",
  S3_ACCESS_KEY_ID: "editagent",
  S3_SECRET_ACCESS_KEY: "editagent-dev-secret",
  S3_REGION: "us-east-1",
};

const apiStorageEnv = {
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  S3_ENDPOINT: "http://minio:9000",
  S3_PUBLIC_ENDPOINT: "http://localhost:9000",
  S3_BUCKET: "editagent",
  S3_ACCESS_KEY_ID: "editagent",
  S3_SECRET_ACCESS_KEY: "editagent-dev-secret",
  S3_REGION: "us-east-1",
  AUTH_JWT_SECRET: "local-development-jwt-secret-32chars",
};

function assertConfigError(run: () => unknown, field: string): void {
  assert.throws(run, (error: unknown) => {
    if (!(error instanceof ConfigurationError)) {
      return false;
    }
    assert.match(error.message, /configuration error/i);
    assert.match(error.message, new RegExp(field));
    return true;
  });
}

test("API config fails when DATABASE_URL is missing", () => {
  assertConfigError(() => parseApiConfig({}), "DATABASE_URL");
});

test("API config fails when DATABASE_URL is empty", () => {
  assertConfigError(() => parseApiConfig({ DATABASE_URL: "" }), "DATABASE_URL");
});

test("API config fails when DATABASE_URL is not a postgres URL", () => {
  assertConfigError(
    () => parseApiConfig({ DATABASE_URL: "http://postgres:5432/editagent" }),
    "DATABASE_URL",
  );
});

test("API config fails when PORT is not a port number", () => {
  assertConfigError(() => parseApiConfig({ ...apiStorageEnv, PORT: "0" }), "PORT");
  assertConfigError(() => parseApiConfig({ ...apiStorageEnv, PORT: "nope" }), "PORT");
});

test("API config parses a database URL and applies port and host defaults", () => {
  const config = parseApiConfig({ ...apiStorageEnv, PATH: "/usr/bin" });
  assert.equal(config.databaseUrl, databaseUrl);
  assert.equal(config.redisUrl, redisUrl);
  assert.equal(config.port, 3001);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.objectStorage.endpoint, "http://minio:9000");
  assert.equal(config.objectStorage.publicEndpoint, "http://localhost:9000");
  assert.equal(config.objectStorage.presignTtlSeconds, 900);
  assert.equal(config.authJwtSecret, "local-development-jwt-secret-32chars");
  assert.equal(config.authCookieSecure, true);
});

test("API config bounds database waits by default and refuses unbounded values", () => {
  const defaults = parseApiConfig(apiStorageEnv);
  assert.equal(defaults.databaseConnectTimeoutMs, 2_000);
  assert.equal(defaults.databaseStatementTimeoutMs, 4_000);
  const custom = parseApiConfig({
    ...apiStorageEnv,
    DATABASE_CONNECT_TIMEOUT_MS: "100",
    DATABASE_STATEMENT_TIMEOUT_MS: "60000",
  });
  assert.equal(custom.databaseConnectTimeoutMs, 100);
  assert.equal(custom.databaseStatementTimeoutMs, 60_000);
  for (const name of ["DATABASE_CONNECT_TIMEOUT_MS", "DATABASE_STATEMENT_TIMEOUT_MS"])
    for (const value of ["", "0", "-1", "99", "60001", "2.5", "1e3", "2s", " 2000", "Infinity"])
      assertConfigError(() => parseApiConfig({ ...apiStorageEnv, [name]: value }), name);
});

test("API config accepts an explicit port and host", () => {
  const config = parseApiConfig({ ...apiStorageEnv, PORT: "3001", HOST: "127.0.0.1" });
  assert.equal(config.port, 3001);
  assert.equal(config.host, "127.0.0.1");
});

test("API config requires a long signing secret and treats only true as a secure cookie", () => {
  assertConfigError(
    () => parseApiConfig({ ...apiStorageEnv, AUTH_JWT_SECRET: "short" }),
    "AUTH_JWT_SECRET",
  );
  const { AUTH_JWT_SECRET: _ignoredSecret, ...withoutSecret } = apiStorageEnv;
  assertConfigError(() => parseApiConfig(withoutSecret), "AUTH_JWT_SECRET");
  assert.equal(
    parseApiConfig({ ...apiStorageEnv, AUTH_COOKIE_SECURE: "true" }).authCookieSecure,
    true,
  );
  assert.equal(
    parseApiConfig({ ...apiStorageEnv, AUTH_COOKIE_SECURE: "false" }).authCookieSecure,
    false,
  );
  assert.equal(
    parseApiConfig({
      ...apiStorageEnv,
      EDITAGENT_RUNTIME: "staging",
      AUTH_COOKIE_SECURE: "true",
      AUTH_TRUSTED_ORIGINS: "https://staging.editagent.test",
    }).authCookieSecure,
    true,
  );
  assertConfigError(
    () =>
      parseApiConfig({
        ...apiStorageEnv,
        EDITAGENT_RUNTIME: "staging",
        AUTH_COOKIE_SECURE: "false",
      }),
    "AUTH_COOKIE_SECURE",
  );
  assert.equal(
    parseApiConfig({
      ...apiStorageEnv,
      EDITAGENT_RUNTIME: "production",
      AUTH_TRUSTED_ORIGINS: "https://editagent.test",
    }).authCookieSecure,
    true,
  );
  assertConfigError(
    () =>
      parseApiConfig({
        ...apiStorageEnv,
        EDITAGENT_RUNTIME: "production",
        AUTH_COOKIE_SECURE: "false",
      }),
    "AUTH_COOKIE_SECURE",
  );
  assertConfigError(
    () => parseApiConfig({ ...apiStorageEnv, EDITAGENT_RUNTIME: "lab" }),
    "EDITAGENT_RUNTIME",
  );
  assertConfigError(
    () =>
      parseApiConfig({
        ...apiStorageEnv,
        EDITAGENT_RUNTIME: "staging",
        AUTH_COOKIE_SECURE: "true",
        AUTH_TRUSTED_ORIGINS: "https://staging.editagent.test",
        AUTH_CLOCK_SKEW_MS: "-1000",
      }),
    "AUTH_CLOCK_SKEW_MS",
  );
  assert.equal(
    parseApiConfig({ ...apiStorageEnv, AUTH_CLOCK_SKEW_MS: "-50" }).authClockSkewMs,
    -50,
  );
});

test("API config rejects a missing public object-storage endpoint and a bad presign TTL", () => {
  const { S3_PUBLIC_ENDPOINT: _ignored, ...withoutPublic } = apiStorageEnv;
  assertConfigError(() => parseApiConfig(withoutPublic), "S3_PUBLIC_ENDPOINT");
  assertConfigError(
    () => parseApiConfig({ ...apiStorageEnv, S3_PRESIGN_TTL_SECONDS: "0" }),
    "S3_PRESIGN_TTL_SECONDS",
  );
  assertConfigError(
    () => parseApiConfig({ ...apiStorageEnv, S3_PRESIGN_TTL_SECONDS: "59" }),
    "S3_PRESIGN_TTL_SECONDS",
  );
});

test("Web config fails when API_BASE_URL is missing or not http", () => {
  assertConfigError(() => parseWebConfig({}), "API_BASE_URL");
  assertConfigError(
    () => parseWebConfig({ API_BASE_URL: "postgres://api:5432/editagent" }),
    "API_BASE_URL",
  );
});

test("Web config parses the API base URL", () => {
  const config = parseWebConfig({ API_BASE_URL: "http://api:3001" });
  assert.equal(config.apiBaseUrl, "http://api:3001");
  assert.equal(config.port, 3000);
});

test("Web config takes only the origin of the storage endpoint", () => {
  const parse = (endpoint?: string) =>
    parseWebConfig({ API_BASE_URL: "http://api:3001", S3_PUBLIC_ENDPOINT: endpoint });
  assert.equal(
    parse("https://storage.test:9443/path?x=1").storageOrigin,
    "https://storage.test:9443",
  );
  assert.equal(parse().storageOrigin, undefined);
  assertConfigError(() => parse("storage.test; script-src *"), "S3_PUBLIC_ENDPOINT");
});

test("Agent worker config fails when DATABASE_URL or REDIS_URL is missing or invalid", () => {
  assertConfigError(() => parseAgentWorkerConfig({ REDIS_URL: redisUrl }), "DATABASE_URL");
  assertConfigError(() => parseAgentWorkerConfig({ DATABASE_URL: databaseUrl }), "REDIS_URL");
  assertConfigError(
    () => parseAgentWorkerConfig({ DATABASE_URL: databaseUrl, REDIS_URL: "http://redis:6379" }),
    "REDIS_URL",
  );
});

const plannerEnv = {
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  EDITAGENT_PLANNER_PROVIDER: "anthropic",
  EDITAGENT_ANTHROPIC_API_KEY_FILE: "/run/secrets/anthropic_api_key",
  EDITAGENT_RENDER_VERSION: "a".repeat(64),
};

test("Agent worker config has no planner unless the operator names a provider", () => {
  // Compose passes an unset variable as an empty string.
  const empty = Object.fromEntries(
    Object.keys(plannerEnv)
      .filter((name) => name.startsWith("EDITAGENT_"))
      .map((name) => [name, ""]),
  );
  for (const more of [{}, empty])
    assert.deepEqual(
      parseAgentWorkerConfig({ DATABASE_URL: databaseUrl, REDIS_URL: redisUrl, ...more }),
      { databaseUrl, redisUrl },
    );
});

test("a planner gets the default model and conservative limits, and both services read the same ones", () => {
  const settings = {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    maxTokensPerRun: 400_000,
    maxCostMicrosPerRun: 750_000,
  };
  assert.deepEqual(parseAgentWorkerConfig(plannerEnv).planner, {
    ...settings,
    apiKeyFile: "/run/secrets/anthropic_api_key",
    renderVersion: "a".repeat(64),
  });
  // The API has no key, and does not need one.
  assert.deepEqual(parsePlannerSettings("API", { EDITAGENT_PLANNER_PROVIDER: "anthropic" }), {
    ...settings,
  });
  const limits = parseAgentWorkerConfig({
    ...plannerEnv,
    EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: "2000000",
    EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: "1",
  }).planner!;
  assert.deepEqual([limits.maxTokensPerRun, limits.maxCostMicrosPerRun], [2_000_000, 1]);
});

test("both services need the render catalog of a planner, and neither needs it without one", () => {
  const { EDITAGENT_ANTHROPIC_API_KEY_FILE: _file, ...shared } = plannerEnv;
  assert.equal(parseServicePlanner("API", shared)?.renderVersion, "a".repeat(64));
  assert.equal(parseServicePlanner("API", { EDITAGENT_RENDER_VERSION: "" }), undefined);
  assert.equal(parseServicePlanner("API", { EDITAGENT_RENDER_VERSION: "a".repeat(64) }), undefined);
  for (const value of [undefined, "", " ", "../catalog", "A".repeat(64)])
    assert.throws(
      () => parseServicePlanner("API", { ...shared, EDITAGENT_RENDER_VERSION: value }),
      (error: unknown) =>
        error instanceof PlannerConfigurationError &&
        error.message.includes("EDITAGENT_RENDER_VERSION") &&
        !error.message.includes("../catalog"),
    );
});

test("an invalid or partial planner configuration is refused, and no message repeats a value", () => {
  const misplaced = "sk-ant-placeholder-that-is-no-key";
  for (const [change, field] of [
    [{ EDITAGENT_PLANNER_PROVIDER: "openai-compatible" }, "EDITAGENT_PLANNER_PROVIDER"],
    [{ EDITAGENT_PLANNER_PROVIDER: "Anthropic" }, "EDITAGENT_PLANNER_PROVIDER"],
    [{ EDITAGENT_PLANNER_PROVIDER: misplaced }, "EDITAGENT_PLANNER_PROVIDER"],
    // Half of a configuration: nothing names the provider.
    [{ EDITAGENT_PLANNER_PROVIDER: "" }, "EDITAGENT_ANTHROPIC_API_KEY_FILE"],
    [{ EDITAGENT_PLANNER_MODEL: "claude-opus-5-5" }, "EDITAGENT_PLANNER_MODEL"],
    [{ EDITAGENT_PLANNER_MODEL: "claude-sonnet-5-5-20260101" }, "EDITAGENT_PLANNER_MODEL"],
    [{ EDITAGENT_PLANNER_MODEL: misplaced }, "EDITAGENT_PLANNER_MODEL"],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: undefined }, "EDITAGENT_ANTHROPIC_API_KEY_FILE"],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: "relative/key" }, "EDITAGENT_ANTHROPIC_API_KEY_FILE"],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: misplaced }, "EDITAGENT_ANTHROPIC_API_KEY_FILE"],
    [{ EDITAGENT_RENDER_VERSION: "" }, "EDITAGENT_RENDER_VERSION"],
    [{ EDITAGENT_RENDER_VERSION: "../catalog" }, "EDITAGENT_RENDER_VERSION"],
    ...["0", "1023", "2000001", "1e5", "-5", "4.5", misplaced].map(
      (value) =>
        [
          { EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: value },
          "EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN",
        ] as const,
    ),
    ...["0", "1000001", "0.5", "$1"].map(
      (value) =>
        [
          { EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: value },
          "EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN",
        ] as const,
    ),
  ] as const)
    assert.throws(
      () => parseAgentWorkerConfig({ ...plannerEnv, ...change }),
      (error: unknown) =>
        error instanceof ConfigurationError &&
        error.message.includes(field) &&
        !error.message.includes(misplaced),
      JSON.stringify(change),
    );
});

test("Media and render worker config fail when object storage settings are missing", () => {
  assertConfigError(
    () => parseMediaWorkerConfig({ DATABASE_URL: databaseUrl, REDIS_URL: redisUrl }),
    "S3_ENDPOINT",
  );
  const { S3_BUCKET: _bucket, ...withoutBucket } = storageEnv;
  assertConfigError(() => parseRenderWorkerConfig(withoutBucket), "S3_BUCKET");
});

test("Media worker config parses platform connection settings", () => {
  const config = parseMediaWorkerConfig(storageEnv);
  assert.equal(config.objectStorage.endpoint, "http://minio:9000");
  assert.equal(config.objectStorage.bucket, "editagent");
  assert.equal(config.objectStorage.accessKeyId, "editagent");
  assert.equal(config.objectStorage.region, "us-east-1");
});
