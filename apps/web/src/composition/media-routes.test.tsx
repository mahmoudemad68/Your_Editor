import assert from "node:assert/strict";
import { test } from "node:test";
import DemoMedia from "../app/(demo)/demo/projects/[demoId]/media/page";
import DemoMediaDetail from "../app/(demo)/demo/projects/[demoId]/media/[mediaAssetId]/page";
import DemoRuns from "../app/(demo)/demo/projects/[demoId]/runs/page";
import DemoRun from "../app/(demo)/demo/projects/[demoId]/runs/[runId]/page";
import DemoPrompts from "../app/(demo)/demo/projects/[demoId]/runs/prompts/page";
import LiveMedia from "../app/(workspace)/projects/[projectId]/media/page";
import LiveMediaDetail from "../app/(workspace)/projects/[projectId]/media/[mediaAssetId]/page";
import LiveRuns from "../app/(workspace)/projects/[projectId]/runs/page";
import LiveRun from "../app/(workspace)/projects/[projectId]/runs/[runId]/page";

const demoId = "demo_project_mixed_language";
const mediaAssetId = "demo_media_mixed_language_1";
const runId = "demo_run_history_mixed_language_03";
const uuid = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const is404 = (error: unknown) =>
  (error as { digest?: string }).digest === "NEXT_HTTP_ERROR_FALLBACK;404";

test("new demo routes require the exact server flag and reject live identifiers", async () => {
  const saved = process.env.EDITAGENT_DEMO_MODE;
  const params = Promise.resolve({ demoId, mediaAssetId, runId });
  try {
    for (const flag of ["Enabled", "enabled ", "enabled"]) {
      process.env.EDITAGENT_DEMO_MODE = flag;
      for (const open of [DemoMedia, DemoMediaDetail, DemoRuns, DemoRun, DemoPrompts]) {
        if (flag === "enabled") assert.ok(await open({ params }));
        else await assert.rejects(open({ params }), is404);
        await assert.rejects(
          open({ params: Promise.resolve({ demoId: uuid, mediaAssetId, runId }) }),
          is404,
        );
      }
    }
    await assert.rejects(
      DemoMediaDetail({ params: Promise.resolve({ demoId, mediaAssetId: uuid }) }),
      is404,
    );
    await assert.rejects(DemoRun({ params: Promise.resolve({ demoId, runId: uuid }) }), is404);
  } finally {
    if (saved === undefined) delete process.env.EDITAGENT_DEMO_MODE;
    else process.env.EDITAGENT_DEMO_MODE = saved;
  }
});

test("new live routes reject demo project, run and source identifiers before rendering or fetching", async () => {
  for (const open of [LiveMedia, LiveMediaDetail, LiveRuns, LiveRun])
    await assert.rejects(
      open({ params: Promise.resolve({ projectId: demoId, mediaAssetId: uuid, runId: uuid }) }),
      is404,
    );
  for (const open of [LiveMediaDetail, LiveRun])
    await assert.rejects(
      open({ params: Promise.resolve({ projectId: uuid, mediaAssetId, runId }) }),
      is404,
    );
});
