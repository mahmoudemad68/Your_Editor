import { test, expect } from "@playwright/test";

// The demo `[demoId]` layout wraps pages in a client boundary that streams a loading state, so a
// page-level notFound() alone would arrive as a streamed 200. The `@guard` slot decides first.
const DEMO = "http://127.0.0.1:3034/demo/projects/demo_project_mixed_language";

async function status(path: string): Promise<number> {
  const response = await fetch(`${DEMO}${path}`, { redirect: "manual" });
  await response.body?.cancel();
  return response.status;
}

test("invalid demo run and media identifiers return a real 404 (QA-UII2-1)", async () => {
  for (const path of [
    "/runs/bogus",
    "/runs/%3Cscript%3E",
    "/runs/018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f",
    "/media/bogus",
    "/media/..%2F..%2Fetc",
    "/renders?job=bogus",
  ])
    expect(await status(path), path).toBe(404);
});

test("valid demo routes, including siblings of the guarded ones, still return 200", async () => {
  for (const path of [
    "/runs",
    "/runs/prompts",
    "/runs/demo_run_history_mixed_language_03",
    "/media",
    "/media/demo_media_mixed_language_1",
    "/renders",
    "/renders?job=demo_job_1",
    "/editor",
  ])
    expect(await status(path), path).toBe(200);
});
