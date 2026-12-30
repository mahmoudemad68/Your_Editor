import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { ConfigurationError, loadApiConfig } from "./config.js";
import { createDatabasePool, createTelemetryPool } from "./database-pool.js";

const databaseUrl = "postgresql://editagent:editagent-dev-password@postgres:5432/editagent";

const apiEnv = {
  DATABASE_URL: databaseUrl,
  REDIS_URL: "redis://redis:6379/0",
  S3_ENDPOINT: "http://minio:9000",
  S3_PUBLIC_ENDPOINT: "http://localhost:9000",
  S3_BUCKET: "editagent",
  S3_ACCESS_KEY_ID: "editagent",
  S3_SECRET_ACCESS_KEY: "editagent-dev-secret",
  S3_REGION: "us-east-1",
  AUTH_JWT_SECRET: "local-development-jwt-secret-32chars",
};

test("the API configuration boundary rejects a missing database URL", () => {
  assert.throws(
    () => loadApiConfig({}),
    (error: unknown) => {
      if (!(error instanceof ConfigurationError)) {
        return false;
      }
      assert.equal(error.processName, "API");
      assert.match(error.message, /API configuration error/);
      assert.match(error.message, /DATABASE_URL is required/);
      assert.match(error.message, /postgresql:\/\//);
      return true;
    },
  );
});

test("the API configuration boundary rejects an invalid database URL", () => {
  assert.throws(() => loadApiConfig({ ...apiEnv, DATABASE_URL: "not-a-url" }), /DATABASE_URL/);
});

test("the API process exits immediately when DATABASE_URL is absent", () => {
  const packageRoot = path.resolve(__dirname, "..", "..");
  const started = Date.now();
  const result = spawnSync(process.execPath, ["dist/main.js"], {
    cwd: packageRoot,
    env: { PATH: process.env["PATH"] ?? "" },
    encoding: "utf8",
    timeout: 10_000,
  });
  const elapsed = Date.now() - started;

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.ok(elapsed < 10_000, `startup took ${elapsed}ms`);
  const output = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  assert.match(output, /API configuration error/);
  assert.match(output, /DATABASE_URL is required/);
  assert.doesNotMatch(output, /Nest application successfully started/);
});

test("a present database URL is returned unchanged", () => {
  const config = loadApiConfig(apiEnv);
  assert.equal(config.databaseUrl, databaseUrl);
  assert.equal(config.redisUrl, "redis://redis:6379/0");
  assert.equal(config.mediaInspectQueue, "media");
  assert.equal(config.objectStorage.endpoint, "http://minio:9000");
  assert.equal(config.objectStorage.publicEndpoint, "http://localhost:9000");
  assert.equal(config.objectStorage.presignTtlSeconds, 900);
  assert.equal(config.authJwtSecret, "local-development-jwt-secret-32chars");
  assert.equal(config.authCookieSecure, true);
});

test("the API pool is always bounded, and an unbounded setting stops startup", () => {
  const config = loadApiConfig(apiEnv);
  assert.equal(config.databaseConnectTimeoutMs, 2_000);
  assert.equal(config.databaseStatementTimeoutMs, 4_000);
  const { options } = createDatabasePool(config);
  assert.equal(options.connectionTimeoutMillis, 2_000);
  assert.equal(options.statement_timeout, 4_000);
  assert.equal(options.query_timeout, 4_500);
  assert.throws(
    () => loadApiConfig({ ...apiEnv, DATABASE_STATEMENT_TIMEOUT_MS: "0" }),
    /DATABASE_STATEMENT_TIMEOUT_MS must be a whole number of milliseconds from 100 through 60000/,
  );
});

test("the telemetry pool is small, short and never looser than the deployment", () => {
  const url = `${databaseUrl}?statement_timeout=0&query_timeout=0&sslmode=no-verify`;
  const config = loadApiConfig({ ...apiEnv, DATABASE_URL: url });
  const pool = createTelemetryPool(config);
  assert.equal(pool.options.max, 2);
  assert.equal(pool.options.connectionTimeoutMillis, 75);
  assert.equal(pool.options.statement_timeout, 100);
  assert.equal(pool.options.query_timeout, 120);
  // The same server, credentials and TLS mode as the pool for requests, and nothing is open yet.
  assert.equal(pool.options.connectionString, createDatabasePool(config).options.connectionString);
  assert.equal(pool.options.connectionString, `${databaseUrl}?sslmode=no-verify`);
  assert.equal(pool.totalCount, 0);
  const tighter = createTelemetryPool({
    ...config,
    databaseConnectTimeoutMs: 50,
    databaseStatementTimeoutMs: 60,
  }).options;
  assert.equal(tighter.connectionTimeoutMillis, 50);
  assert.equal(tighter.statement_timeout, 60);
  assert.equal(tighter.query_timeout, 80);
});

test("a DATABASE_URL loses only the parameters that would replace a validated limit", () => {
  const connection = (url: string) =>
    createDatabasePool(loadApiConfig({ ...apiEnv, DATABASE_URL: url })).options;
  const kept =
    "sslmode=verify-full&application_name=a%2Bb&options=-c+search_path%3Dapp&lock_timeout=900";
  const mixed = connection(
    `postgresql://us%40er:p%2Fw%3Fd@db.example:6432/edit%20agent?statement_timeout=0&${kept}&query_timeout=0&query_timeout=9`,
  );
  assert.equal(
    mixed.connectionString,
    `postgresql://us%40er:p%2Fw%3Fd@db.example:6432/edit%20agent?${kept}`,
  );
  assert.equal(mixed.statement_timeout, 4_000);
  assert.equal(mixed.query_timeout, 4_500);
  assert.equal(mixed.connectionTimeoutMillis, 2_000);
  // Without such a parameter the URL is not rewritten, not even its escaping.
  const untouched = `${databaseUrl}?application_name=a%20b&sslmode=no-verify`;
  assert.equal(connection(untouched).connectionString, untouched);
});

test("render catalog identity is optional and strictly operator configured", () => {
  assert.throws(
    () => loadApiConfig({ ...apiEnv, EDITAGENT_RENDER_VERSION: "a".repeat(64) + "\n" }),
    ConfigurationError,
  );
  assert.equal(loadApiConfig(apiEnv).renderVersion, undefined);
  assert.equal(
    loadApiConfig({ ...apiEnv, EDITAGENT_RENDER_VERSION: "a".repeat(64) }).renderVersion,
    "a".repeat(64),
  );
  assert.throws(
    () => loadApiConfig({ ...apiEnv, EDITAGENT_RENDER_VERSION: "../catalog" }),
    ConfigurationError,
  );
});

test("the API reads the planner that the agent worker has, and never where its key is", () => {
  assert.equal("planner" in loadApiConfig(apiEnv), false);
  // Compose passes an unset variable as an empty string.
  assert.equal("planner" in loadApiConfig({ ...apiEnv, EDITAGENT_PLANNER_PROVIDER: "" }), false);
  const key = "/run/secrets/anthropic_api_key",
    config = loadApiConfig({
      ...apiEnv,
      EDITAGENT_PLANNER_PROVIDER: "anthropic",
      EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: "200000",
      EDITAGENT_RENDER_VERSION: "a".repeat(64),
      EDITAGENT_ANTHROPIC_API_KEY_FILE: key,
    });
  assert.deepEqual(config.planner, {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    maxTokensPerRun: 200_000,
    maxCostMicrosPerRun: 750_000,
    renderVersion: "a".repeat(64),
  });
  assert.equal(JSON.stringify(config).includes(key), false);
  for (const change of [
    { EDITAGENT_PLANNER_PROVIDER: "openai-compatible" },
    { EDITAGENT_PLANNER_PROVIDER: undefined },
    { EDITAGENT_PLANNER_MODEL: "claude-sonnet-5-6" },
    { EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: "0" },
    // The worker cannot start without it, so the API opens no run for a planner either.
    { EDITAGENT_RENDER_VERSION: undefined },
    { EDITAGENT_RENDER_VERSION: "" },
  ])
    assert.throws(
      () =>
        loadApiConfig({
          ...apiEnv,
          EDITAGENT_PLANNER_PROVIDER: "anthropic",
          EDITAGENT_PLANNER_MODEL: "claude-sonnet-5-5",
          EDITAGENT_RENDER_VERSION: "a".repeat(64),
          ...change,
        }),
      ConfigurationError,
    );
});
