import assert from "node:assert/strict";
import { test } from "node:test";
import DemoMedia from "../app/[locale]/(demo)/demo/projects/[demoId]/media/page";
import DemoMediaDetail from "../app/[locale]/(demo)/demo/projects/[demoId]/media/[mediaAssetId]/page";
import DemoRuns from "../app/[locale]/(demo)/demo/projects/[demoId]/runs/page";
import DemoRun from "../app/[locale]/(demo)/demo/projects/[demoId]/runs/[runId]/page";
import DemoPrompts from "../app/[locale]/(demo)/demo/projects/[demoId]/runs/prompts/page";
import { safeReturnTo } from "../presentation/auth-validation";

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

test("live media and run return paths refuse demo project, source and run identifiers", () => {
  for (const path of [
    `/projects/${demoId}/media`,
    `/projects/${demoId}/runs`,
    `/projects/${uuid}/media/${mediaAssetId}`,
    `/projects/${uuid}/runs/${runId}`,
  ])
    assert.equal(safeReturnTo(path), "/");
});
