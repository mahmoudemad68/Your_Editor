import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import DemoScenarioLayout from "../app/[locale]/(demo)/demo/workspaces/[scenarioId]/layout";
import DemoWorkspacePage from "../app/[locale]/(demo)/demo/workspaces/[scenarioId]/page";
import DemoProjectPage from "../app/[locale]/(demo)/demo/workspaces/[scenarioId]/projects/[demoId]/page";
import { DEMO_MODE_ENV, demoEditorEntry, resolveDemoScenario } from "./workspace-mode";

const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";
const SCENARIO = "podcast-en";
const DEMO_PROJECT = "demo_project_podcast_en";
const LIVE_PROJECT = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";

function withDemoMode(value: string | undefined, run: () => Promise<void>) {
  return async () => {
    const previous = process.env[DEMO_MODE_ENV];
    if (value === undefined) delete process.env[DEMO_MODE_ENV];
    else process.env[DEMO_MODE_ENV] = value;
    try {
      await run();
    } finally {
      if (previous === undefined) delete process.env[DEMO_MODE_ENV];
      else process.env[DEMO_MODE_ENV] = previous;
    }
  };
}

async function assertNotFound(render: () => unknown) {
  await assert.rejects(
    async () => {
      await render();
    },
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { digest?: unknown }).digest === NOT_FOUND_DIGEST,
  );
}

const layout = (scenarioId: string) =>
  DemoScenarioLayout({ children: null, params: Promise.resolve({ scenarioId }) });
const dashboard = (scenarioId: string) =>
  DemoWorkspacePage({ params: Promise.resolve({ scenarioId }) });
const projectPage = (scenarioId: string, demoId: string) =>
  DemoProjectPage({ params: Promise.resolve({ scenarioId, demoId }) });

for (const value of [undefined, "", "true", "1", "ENABLED", "enabled ", " enabled"]) {
  test(
    `demo workspace routes are a 404 when EDITAGENT_DEMO_MODE is ${JSON.stringify(value ?? null)}`,
    withDemoMode(value, async () => {
      await assertNotFound(() => layout(SCENARIO));
      await assertNotFound(() => dashboard(SCENARIO));
      await assertNotFound(() => projectPage(SCENARIO, DEMO_PROJECT));
      assert.equal(resolveDemoScenario(SCENARIO), null);
      // The live project page offers no demo editor link either.
      assert.equal(demoEditorEntry(), null);
    }),
  );
}

test(
  "enabled demo workspace routes render known scenarios and demo identities only",
  withDemoMode("enabled", async () => {
    assert.equal(await layout(SCENARIO), null);
    assert.ok(await dashboard(SCENARIO));
    assert.ok(await projectPage(SCENARIO, DEMO_PROJECT));
    assert.ok(demoEditorEntry()?.startsWith("/demo/projects/demo_"));

    for (const scenario of ["unknown", "podcast-EN", "../podcast-en", ""]) {
      await assertNotFound(() => layout(scenario));
      await assertNotFound(() => dashboard(scenario));
      await assertNotFound(() => projectPage(scenario, DEMO_PROJECT));
    }
    // A production identity never opens inside the demo workspace.
    await assertNotFound(() => projectPage(SCENARIO, LIVE_PROJECT));
    await assertNotFound(() => projectPage(SCENARIO, "project_1"));
  }),
);
