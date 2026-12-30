import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ConfigurationError, loadAgentWorkerConfig, loadControlledReplayConfig } from "./config.js";
import {
  AGENT_RENDER_BUDGET_MS,
  AgentError,
  assertControlledReplayPermit,
} from "@editagent/agent-core";

const databaseUrl = "postgresql://editagent:editagent-dev-password@postgres:5432/editagent";
const redisUrl = "redis://redis:6379/0";

test("controlled replay configuration is explicit, non-production and cannot be serialized into API authority", () => {
  const env = {
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    NODE_ENV: "test",
    EDITAGENT_RUNTIME: "development",
    EDITAGENT_REPLAY_QUALIFICATION: "isolated-v1",
  };
  const config = loadControlledReplayConfig(env);
  assert.doesNotThrow(() => assertControlledReplayPermit(config.permit));
  assert.throws(
    () => assertControlledReplayPermit(JSON.parse(JSON.stringify(config.permit))),
    AgentError,
  );
  for (const change of [
    { NODE_ENV: "production" },
    { EDITAGENT_RUNTIME: "production" },
    { EDITAGENT_REPLAY_QUALIFICATION: undefined },
  ])
    assert.throws(() => loadControlledReplayConfig({ ...env, ...change }), AgentError);
  assert.throws(() => loadControlledReplayConfig({ ...env, DATABASE_URL: "" }), ConfigurationError);
});

test("the render budget is 15 minutes, can be configured and refuses any other value", () => {
  const load = (EDITAGENT_AGENT_RENDER_BUDGET_MS?: string) =>
    loadControlledReplayConfig({
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      NODE_ENV: "test",
      EDITAGENT_RUNTIME: "development",
      EDITAGENT_REPLAY_QUALIFICATION: "isolated-v1",
      EDITAGENT_AGENT_RENDER_BUDGET_MS,
    }).renderBudgetMs;
  assert.equal(AGENT_RENDER_BUDGET_MS, 900_000);
  assert.deepEqual([load(), load(" "), load("600000")], [900_000, 900_000, 600_000]);
  assert.deepEqual([load("1000"), load("3600000")], [1000, 3_600_000]);
  for (const value of ["0", "999", "3600001", "15m", "-1000", "1e6", "1000.5", "Infinity"])
    assert.throws(
      () => load(value),
      (error: unknown) =>
        error instanceof ConfigurationError &&
        error.message.includes("EDITAGENT_AGENT_RENDER_BUDGET_MS"),
      value,
    );
});

test("agent-worker configuration fails when DATABASE_URL is missing", () => {
  assert.throws(
    () => loadAgentWorkerConfig({ REDIS_URL: redisUrl }),
    (error: unknown) => {
      if (!(error instanceof ConfigurationError)) {
        return false;
      }
      assert.match(error.message, /Agent worker configuration error/);
      assert.match(error.message, /DATABASE_URL is required/);
      return true;
    },
  );
});

test("agent-worker configuration fails when REDIS_URL is invalid", () => {
  assert.throws(
    () => loadAgentWorkerConfig({ DATABASE_URL: databaseUrl, REDIS_URL: "http://redis:6379" }),
    /REDIS_URL/,
  );
});

test("the agent-worker process exits when DATABASE_URL is absent", () => {
  const packageRoot = path.resolve(__dirname, "..", "..");
  const result = spawnSync(process.execPath, ["dist/index.js"], {
    cwd: packageRoot,
    env: { PATH: process.env["PATH"] ?? "", REDIS_URL: redisUrl },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr ?? "", /DATABASE_URL is required/);
});
test("invalid configuration never echoes URL credentials or private error details", () => {
  const result = spawnSync(process.execPath, ["dist/index.js"], {
    cwd: path.resolve(__dirname, "..", ".."),
    env: {
      PATH: process.env.PATH ?? "",
      DATABASE_URL: databaseUrl,
      REDIS_URL: "http://private-account:private-password@private-host.invalid/private-path",
    },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /configuration error/);
  assert.doesNotMatch(result.stderr, /private-account|private-password|private-host|private-path/);
});

test("an invalid planner configuration stops the process, and it never prints a value of it", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "planner-start-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = randomBytes(24).toString("hex"),
    file = (name: string, content: string, mode: number) => {
      const target = path.join(directory, name);
      writeFileSync(target, content);
      chmodSync(target, mode);
      return target;
    };
  const enabled = {
    EDITAGENT_PLANNER_PROVIDER: "anthropic",
    EDITAGENT_ANTHROPIC_API_KEY_FILE: file("private", key, 0o400),
    EDITAGENT_RENDER_VERSION: "d".repeat(64),
  };
  const cases: [Record<string, string>, RegExp][] = [
    [{ EDITAGENT_PLANNER_PROVIDER: "openai" }, /EDITAGENT_PLANNER_PROVIDER must be anthropic/],
    [{ EDITAGENT_PLANNER_PROVIDER: "" }, /without EDITAGENT_PLANNER_PROVIDER/],
    [{ EDITAGENT_PLANNER_MODEL: "claude-opus-5-5" }, /must be one of: claude-sonnet-5-5/],
    // The key itself in the place of its path, of the model and of a limit.
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: key }, /absolute path of the file/],
    [{ EDITAGENT_PLANNER_MODEL: key }, /must be one of/],
    [{ EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: key }, /whole number from 1 to 1000000/],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: "" }, /absolute path of the file/],
    [{ EDITAGENT_RENDER_VERSION: "" }, /EDITAGENT_RENDER_VERSION/],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: path.join(directory, "none") }, /cannot be opened/],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: directory }, /not a regular file/],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: file("open", key, 0o444) }, /open to every user/],
    [{ EDITAGENT_ANTHROPIC_API_KEY_FILE: file("two", `${key} ${key}`, 0o400) }, /not hold one key/],
  ];
  for (const [change, message] of cases) {
    const result = spawnSync(process.execPath, ["dist/index.js"], {
      cwd: path.resolve(__dirname, "..", ".."),
      // Nothing listens there: the process must end before it connects.
      env: {
        PATH: process.env.PATH ?? "",
        DATABASE_URL: "postgresql://editagent@127.0.0.1:1/editagent",
        REDIS_URL: "redis://127.0.0.1:1/0",
        ...enabled,
        ...change,
      },
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, String(message));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
    for (const secret of [key, directory]) assert.equal(result.stderr.includes(secret), false);
  }
});
