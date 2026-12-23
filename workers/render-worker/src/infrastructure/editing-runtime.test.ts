import assert from "node:assert/strict";
import { test } from "node:test";
import type { BullMqJobQueue } from "@editagent/job-queue";
import { REVIEWED_TOOLS, ToolRegistry, type ToolManifest } from "@editagent/tool-sdk";
import type { Pool } from "pg";
import { createEditingRuntime } from "./editing-runtime.js";
import type { RenderObjects } from "./storage.js";

/** Composition only. The ports are stored, not used, until a call arrives. */
const compose = () =>
  createEditingRuntime({} as Pool, {} as BullMqJobQueue, {} as RenderObjects, {
    projectBudgetMicros: 1000,
    costMicros: 10,
  });

test("US-319: the render worker composes only reviewed tools", () => {
  const tools = compose().registry.discover();
  assert.equal(tools.length, 7);
  for (const m of tools) assert.ok(REVIEWED_TOOLS.has(`${m.name}@${m.version}`), m.name);
});

test("US-319: the render worker refuses to start with an unreviewed tool", (t) => {
  const register = ToolRegistry.prototype.register;
  for (const [change, expected] of [
    [{ version: "1.1.0" }, /editing\.crop-video@1\.1\.0: not a reviewed tool/],
    [
      { permissions: ["project.read", "asset.read", "render.create", "analysis.read"] },
      /editing\.crop-video@1\.0\.0: permissions differ/,
    ],
  ] as const) {
    const mocked = t.mock.method(
      ToolRegistry.prototype,
      "register",
      function (
        this: ToolRegistry,
        manifest: ToolManifest,
        binding: Parameters<typeof register>[1],
      ) {
        const changed = manifest.name === "editing.crop-video" ? change : {};
        register.call(this, { ...manifest, ...changed }, binding);
      },
    );
    assert.throws(compose, { code: "invalid_manifest", message: expected });
    mocked.mock.restore();
  }
});
