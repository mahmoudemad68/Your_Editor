import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEMO_MODE_ENV,
  demoScenarioCatalog,
  isDemoModeEnabled,
  liveWorkspaceMode,
  resolveDemoWorkspace,
} from "./workspace-mode";
import { DEMO_LABEL } from "../contracts/workspace-mode";

const LIVE_PROJECT = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const enabled = { [DEMO_MODE_ENV]: "enabled" };

test("demo mode is enabled only by the exact server value `enabled`", () => {
  assert.equal(DEMO_MODE_ENV, "EDITAGENT_DEMO_MODE");
  assert.equal(isDemoModeEnabled({}), false, "unset");
  for (const value of [
    "",
    " ",
    "true",
    "1",
    "yes",
    "on",
    "Enabled",
    "ENABLED",
    "enabled ",
    " enabled",
    "enabled\n",
    "enable",
    "disabled",
    "demo",
  ])
    assert.equal(isDemoModeEnabled({ [DEMO_MODE_ENV]: value }), false, JSON.stringify(value));
  assert.equal(isDemoModeEnabled(enabled), true);
  // Similar-looking variables do not count.
  assert.equal(isDemoModeEnabled({ NEXT_PUBLIC_EDITAGENT_DEMO_MODE: "enabled" }), false);
  assert.equal(isDemoModeEnabled({ editagent_demo_mode: "enabled" }), false);
});

test("the default process environment keeps the demo disabled", () => {
  const previous = process.env[DEMO_MODE_ENV];
  delete process.env[DEMO_MODE_ENV];
  try {
    assert.equal(isDemoModeEnabled(), false);
    assert.equal(demoScenarioCatalog(), null);
    assert.equal(resolveDemoWorkspace("demo_project_podcast_en"), null);
  } finally {
    if (previous !== undefined) process.env[DEMO_MODE_ENV] = previous;
  }
});

test("the scenario catalog exists only when enabled and is serializable data", () => {
  assert.equal(demoScenarioCatalog({}), null);
  const catalog = demoScenarioCatalog(enabled);
  assert.ok(catalog);
  assert.deepEqual(
    catalog.map((item) => item.scenarioId),
    ["podcast-en", "lesson-ar", "mixed-language", "failures"],
  );
  assert.deepEqual(JSON.parse(JSON.stringify(catalog)), catalog);
  for (const item of catalog) {
    assert.match(item.projectId, /^demo_/);
    assert.match(item.timelineId, /^demo_/);
    assert.equal(item.provenance.simulated, true);
  }
});

test("only known demo identifiers resolve to a demo workspace; live identities never do", () => {
  const resolved = resolveDemoWorkspace("demo_project_lesson_ar", enabled);
  assert.ok(resolved);
  assert.equal(resolved.mode.kind, "demo");
  assert.equal(resolved.mode.label, DEMO_LABEL);
  assert.equal(resolved.mode.scenarioId, "lesson-ar");
  assert.deepEqual(JSON.parse(JSON.stringify(resolved)), resolved);
  for (const id of [
    LIVE_PROJECT,
    "demo_project_unknown",
    "Demo_project_lesson_ar",
    "demo_project_lesson_ar/../x",
    "demo_",
    "",
  ])
    assert.equal(resolveDemoWorkspace(id, enabled), null, id);
  assert.equal(resolveDemoWorkspace("demo_project_lesson_ar", {}), null);
});

test("live mode is fixed and takes no request input", () => {
  assert.equal(liveWorkspaceMode.length, 0);
  assert.deepEqual(liveWorkspaceMode(), {
    kind: "live",
    provenance: { kind: "live-service", simulated: false },
  });
  // The demo resolvers accept only a route identifier and the server environment.
  assert.equal(resolveDemoWorkspace.length, 1);
  assert.equal(isDemoModeEnabled.length, 0);
});
