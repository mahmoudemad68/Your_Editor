/** One set of operator settings, through compose.yaml, into the compiled configuration loaders of the
 * API and of the agent worker. No process, database or container starts, and no key exists. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
const { load } = createRequire(import.meta.resolve("eslint"))("js-yaml");
const { loadApiConfig } = require(path.join(root, "apps/api/dist/infrastructure/config.js"));
const { loadAgentWorkerConfig } = require(
  path.join(root, "workers/agent-worker/dist/infrastructure/config.js"),
);
const { services } = load(readFileSync(path.join(root, "compose.yaml"), "utf8"));

/** `${NAME}`, `${NAME:-default}` and `${NAME:+value}`, the innermost first, as Compose reads them. */
function interpolated(text, settings) {
  const variable = /\$\{([A-Z0-9_]+)(?::([-+])([^${}]*))?\}/;
  let value = String(text);
  while (variable.test(value))
    value = value.replace(variable, (_all, name, operator, word) => {
      const set = settings[name] ?? "";
      if (operator === "+") return set && word;
      return set || (word ?? "");
    });
  return value;
}
function environment(service, settings) {
  // This reader leaves a YAML merge as a key of its own.
  const { "<<": merged = [], ...own } = services[service].environment;
  return Object.fromEntries(
    Object.entries(Object.assign({}, ...[merged].flat(), own)).map(([name, value]) => [
      name,
      interpolated(value, settings),
    ]),
  );
}
const refusal = (start) => {
  try {
    start();
    return null;
  } catch (error) {
    return error.message;
  }
};
const started = (settings) => ({
  api: refusal(() => loadApiConfig(environment("api", settings))),
  worker: refusal(() => loadAgentWorkerConfig(environment("agent-worker", settings))),
});

const complete = {
  EDITAGENT_PLANNER_PROVIDER: "anthropic",
  EDITAGENT_RENDER_VERSION: "d".repeat(64),
  EDITAGENT_ANTHROPIC_API_KEY_FILE: "/etc/editagent/anthropic-api-key",
};

test("the API and the agent worker read the same planner from the same Compose settings", () => {
  const { apiKeyFile, ...planner } = loadAgentWorkerConfig(
    environment("agent-worker", complete),
  ).planner;
  const api = loadApiConfig(environment("api", complete));
  assert.deepEqual(api.planner, planner);
  assert.equal(planner.renderVersion, complete.EDITAGENT_RENDER_VERSION);
  assert.equal(apiKeyFile, "/run/secrets/anthropic_api_key");
  assert.equal(JSON.stringify(environment("api", complete)).includes("anthropic-api-key"), false);
  // Without a planner both start, also with the render catalog that exports need.
  for (const settings of [{}, { EDITAGENT_RENDER_VERSION: "d".repeat(64) }]) {
    assert.deepEqual(started(settings), { api: null, worker: null });
    assert.equal(loadApiConfig(environment("api", settings)).planner, undefined);
  }
});

test("neither service starts with a part of the shared planner settings", () => {
  for (const [change, name] of [
    [{ EDITAGENT_RENDER_VERSION: "" }, "EDITAGENT_RENDER_VERSION"],
    [{ EDITAGENT_RENDER_VERSION: "latest" }, "EDITAGENT_RENDER_VERSION"],
    [{ EDITAGENT_PLANNER_PROVIDER: "openai" }, "EDITAGENT_PLANNER_PROVIDER"],
    [
      { EDITAGENT_PLANNER_PROVIDER: "", EDITAGENT_PLANNER_MODEL: "claude-sonnet-5-5" },
      "EDITAGENT_PLANNER_MODEL",
    ],
    [{ EDITAGENT_PLANNER_MODEL: "another" }, "EDITAGENT_PLANNER_MODEL"],
    [{ EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN: "0" }, "EDITAGENT_PLANNER_MAX_TOKENS_PER_RUN"],
    [
      { EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN: "1.5" },
      "EDITAGENT_PLANNER_MAX_COST_MICROS_PER_RUN",
    ],
  ]) {
    const { api, worker } = started({ ...complete, ...change });
    assert.ok(api?.includes(name), `the API: ${name}`);
    assert.ok(worker?.includes(name), `the agent worker: ${name}`);
  }
});

test("only the agent worker knows whether there is a key file, and it does not start without one", () => {
  const { api, worker } = started({ ...complete, EDITAGENT_ANTHROPIC_API_KEY_FILE: "" });
  assert.equal(api, null);
  assert.match(worker, /EDITAGENT_ANTHROPIC_API_KEY_FILE/);
});
