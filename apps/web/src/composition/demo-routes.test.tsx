import "../presentation/dom-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import DemoLayout from "../app/(demo)/layout";
import DemoPage from "../app/(demo)/demo/page";
import DemoEditorPage from "../app/(demo)/demo/projects/[demoId]/editor/page";
import DemoProjectLayout from "../app/(demo)/demo/projects/[demoId]/layout";
import { DEMO_MODE_ENV } from "./workspace-mode";

const NOT_FOUND_DIGEST = "NEXT_HTTP_ERROR_FALLBACK;404";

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

const editor = (demoId: string) => DemoEditorPage({ params: Promise.resolve({ demoId }) });
const projectLayout = (demoId: string) =>
  DemoProjectLayout({ children: null, params: Promise.resolve({ demoId }) });

for (const value of [undefined, "", "true", "ENABLED", "enabled "]) {
  test(
    `every demo route is a 404 when EDITAGENT_DEMO_MODE is ${JSON.stringify(value ?? null)}`,
    withDemoMode(value, async () => {
      await assertNotFound(() => DemoLayout({ children: null }));
      await assertNotFound(() => DemoPage());
      await assertNotFound(() => projectLayout("demo_project_podcast_en"));
      await assertNotFound(() => editor("demo_project_podcast_en"));
    }),
  );
}

test(
  "enabled demo routes render; unknown or live identities are still a 404",
  withDemoMode("enabled", async () => {
    assert.ok(DemoLayout({ children: null }));
    assert.ok(DemoPage());
    assert.ok(await editor("demo_project_podcast_en"));
    assert.equal(await projectLayout("demo_project_podcast_en"), null);
    for (const id of ["demo_project_missing", "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f"]) {
      await assertNotFound(() => projectLayout(id));
      await assertNotFound(() => editor(id));
    }
  }),
);
