import { test, expect } from "@playwright/test";
import { randomUUID, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseMediaAnalysis } from "@editagent/schemas";
import {
  captionFailedRequest,
  captionFailureCategory,
  captionPagePath,
  sanitizeCaptionDiagnostics,
  type CaptionStep,
} from "../../../tools/render/caption-diagnostics.mjs";
import type { EditorTimeline } from "../src/editor-contract";

/** Real browser/services/native Small only. No route mocks, preinserted words or fake jobs. */
test("bilingual upload → real analysis → caption tools → undo/edit/reload → render/play/download", async ({
  page,
  baseURL,
}) => {
  const root = path.resolve(__dirname, "../../.."),
    privateDir = path.join(root, ".local/caption-private"),
    publicDir = path.join(root, ".local/caption-public");
  await mkdir(privateDir, { recursive: true });
  await mkdir(publicDir, { recursive: true });
  let phase = "authentication";
  let lastStartedStep: CaptionStep | undefined;
  let lastFailedRequest: ReturnType<typeof captionFailedRequest>;
  let currentStepSawPageError = false;
  let timelineReadStatus: number | undefined;
  const startStep = (step: CaptionStep) => {
    lastStartedStep = step;
    currentStepSawPageError = false;
    timelineReadStatus = undefined;
  };
  const recordFailedRequest = (url: string, status?: number) => {
    lastFailedRequest = captionFailedRequest(url, baseURL, status) ?? lastFailedRequest;
  };
  page.on("response", (response) => recordFailedRequest(response.url(), response.status()));
  page.on("requestfailed", (request) => recordFailedRequest(request.url()));
  page.on("pageerror", () => {
    currentStepSawPageError = true;
  });
  // APIRequestContext calls do not emit Page request events.
  const get = async (route: string) => {
    try {
      const response = await page.request.get(route);
      recordFailedRequest(response.url(), response.status());
      return response;
    } catch (error) {
      recordFailedRequest(route);
      throw error;
    }
  };
  try {
    startStep("sign-up-page");
    await page.goto("/sign-up");
    startStep("sign-up-email");
    await page.getByLabel("Email", { exact: true }).fill(`caption-${randomUUID()}@example.test`);
    startStep("sign-up-password");
    await page.getByLabel("Password", { exact: true }).fill(`Test-only-${randomUUID()}!`);
    startStep("sign-up-submit");
    await page.getByRole("button", { name: "Sign up", exact: true }).click();
    startStep("signed-in-visible");
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    startStep("create-project-open");
    await page.getByRole("button", { name: "Create project", exact: true }).first().click();
    startStep("create-project-name");
    await page.getByLabel("Project name", { exact: true }).fill("Bilingual caption qualification");
    startStep("create-project-submit");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    startStep("open-project");
    await page.getByRole("link", { name: "Open project" }).click();
    const projectId = new URL(page.url()).pathname.split("/").pop()!;
    phase = "upload-inspection";
    startStep("upload-source");
    await page.locator("#media-file").setInputFiles(path.join(privateDir, "source.mp4"));
    startStep("inspection-completed");
    await expect(
      page.getByRole("region", { name: "Inspection job" }).getByText("Completed", { exact: true }),
    ).toBeVisible({ timeout: 60000 });
    const library = page.getByRole("region", { name: "Media Library" });
    const link = library.getByRole("link", { name: "Edit video" });
    startStep("media-library-edit-video-visible");
    await expect(link).toBeVisible({ timeout: 60000 });
    startStep("media-library-edit-video-href");
    const href = await link.getAttribute("href"),
      assetId = new URL(href!, page.url()).searchParams.get("media")!;
    phase = "real-small-analysis";
    startStep("view-analysis");
    await library.getByRole("button", { name: "View analysis" }).click();
    let document: ReturnType<typeof parseMediaAnalysis> | null = null;
    startStep("wait-completed-analysis");
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const response = await get(`/api/projects/${projectId}/media/${assetId}/analysis`);
      if (response.ok()) {
        const d = parseMediaAnalysis((await response.json()).data);
        if (
          d.sections.transcript.status === "completed" &&
          d.sections.audio.status === "completed"
        ) {
          document = d;
          break;
        }
      }
      await page.waitForTimeout(500);
    }
    startStep("analysis-completed");
    expect(document?.sections?.transcript?.status).toBe("completed");
    if (!document || document.sections.transcript.status !== "completed")
      throw new Error("Completed analysis is unavailable.");
    const transcript = document.sections.transcript,
      model = transcript.provenance.model;
    startStep("analysis-model-available");
    if (!model) throw new Error("Model identity is unavailable.");
    startStep("analysis-model-name");
    expect(model.name).toBe("faster-whisper-small");
    startStep("analysis-model-identity");
    expect(model.sha256).toBe("4e456821bbeabf0923f07220a86c1c14a8820bc83e78ae638d4474207b70aedd");
    // Counts/hashes only in reports. The original licensed EN/AR source identities
    // establish bilingual input; recognized text is never a language detector here.
    const words = transcript.data.segments.flatMap((s) => s.words);
    startStep("analysis-first-excerpt-words");
    expect(words.filter((w) => BigInt(w.startUs) < 8000000n).length).toBeGreaterThan(4);
    startStep("analysis-second-excerpt-words");
    expect(words.filter((w) => BigInt(w.startUs) >= 8000000n).length).toBeGreaterThan(4);
    phase = "caption-tool-persistence";
    startStep("media-library-edit-video");
    await link.click();
    startStep("create-timeline-from-video");
    await page.getByRole("button", { name: "Create timeline from video", exact: true }).click();
    const timeline = page.getByRole("region", { name: "Timeline" });
    startStep("editor-timeline-visible");
    await expect(timeline).toBeVisible();
    startStep("editor-timeline-id");
    const timelineId = (await timeline.getAttribute("data-timeline-id"))!;
    startStep("editor-timeline-initial-hash");
    const original = await timeline.getAttribute("data-timeline-sha256");
    startStep("add-word-captions");
    await page.getByRole("button", { name: "Add word-synchronized captions", exact: true }).click();
    const panel = page.getByRole("region", { name: "Word-synchronized captions" });
    startStep("wait-saved-caption-blocks");
    await expect(panel.getByRole("status")).toContainText("saved caption blocks", {
      timeout: 15000,
    });
    const read = async () => {
      const r = await get(`/api/projects/${projectId}/editor/${timelineId}`);
      timelineReadStatus = r.status();
      expect(r.ok()).toBe(true);
      return (await r.json()).data as EditorTimeline;
    };
    startStep("read-saved-caption");
    let saved = await read();
    startStep("saved-caption-hash-changed");
    expect(saved.stateSha256).not.toBe(original);
    startStep("saved-caption-available");
    const caption = saved.timeline.captionsV1?.[0];
    if (!caption) throw new Error("Caption persistence is unavailable.");
    startStep("saved-caption-font-size");
    expect(caption.style.fontSize).toBe(14);
    startStep("saved-caption-evidence-kind");
    expect(caption.evidence.kind).toBe("media-analysis");
    startStep("saved-caption-source");
    expect(caption.sourceSha256).toBe(document.source.sha256);
    startStep("saved-caption-word-tuples");
    const projected = caption.blocks.flatMap((b) => b.lines.flat());
    const expected = words.map((w) => ({
      text: w.text,
      startUs: w.startUs,
      endUs: w.endUs,
      confidence: w.confidence ?? null,
    }));
    expect(projected).toEqual(expected);
    const tupleHash = createHash("sha256").update(JSON.stringify(expected)).digest("hex");
    const captionHash = saved.stateSha256;
    startStep("style-highlight-color");
    await page.getByLabel("Caption highlight color").fill("#00ff00");
    startStep("style-post");
    await page.getByRole("button", { name: "Update caption style", exact: true }).click();
    startStep("wait-highlight-style");
    await expect
      .poll(async () => (await read()).timeline.captionsV1?.[0]?.style.highlight)
      .toBe("#00ff00");
    startStep("reload");
    await page.reload();
    startStep("reloaded-highlight-style");
    await expect(page.getByLabel("Caption highlight color")).toHaveValue("#00ff00");
    startStep("undo");
    await page.getByRole("button", { name: "Undo last caption edit", exact: true }).click();
    startStep("wait-undo-hash");
    await expect.poll(async () => (await read()).stateSha256).toBe(captionHash);
    startStep("undo-highlight-style");
    await expect(page.getByLabel("Caption highlight color")).toHaveValue("#ffff00");
    // Choose a real inter-block frame boundary, never guess a lexical timestamp.
    startStep("split-boundary");
    let splitFrame: number | null = null;
    for (let i = 0; i < caption.blocks.length - 1; i++) {
      const f = Math.ceil(Number(caption.blocks[i]!.endUs) / 40000);
      if (f * 40000 <= Number(caption.blocks[i + 1]!.startUs) && f > 0 && f < 400) {
        splitFrame = f;
        break;
      }
    }
    expect(splitFrame).not.toBeNull();
    startStep("split-time");
    await page.getByLabel("Split at (timeline seconds)").fill(String(splitFrame! / 25));
    startStep("split");
    await page.getByRole("button", { name: "Split clip", exact: true }).click();
    startStep("split-clip-count");
    await expect(timeline.locator("[data-clip-id]")).toHaveCount(2);
    startStep("read-split-timeline");
    saved = await read();
    const savedHash = saved.stateSha256;
    startStep("reload-split");
    await page.reload();
    startStep("snapshot-check");
    await expect(timeline).toHaveAttribute("data-timeline-sha256", savedHash);
    startStep("snapshot-caption-check");
    expect((await read()).timeline.captionsV1).toEqual(saved.timeline.captionsV1);
    startStep("saved-captions-screenshot");
    await page.screenshot({
      path: path.join(publicDir, "saved-captions.png"),
      fullPage: true,
      mask: [page.locator("header .text-muted")],
    });
    phase = "real-remotion-render";
    startStep("open-render-dialog");
    await page.getByRole("button", { name: "Render saved timeline", exact: true }).click();
    // UI-B9b: the editor opens the export dialog; confirm the saved-timeline render.
    startStep("start-render");
    await page
      .getByRole("dialog", { name: "Export video" })
      .getByRole("button", { name: "Start render", exact: true })
      .click();
    const job = page.getByRole("region", { name: "Export job" });
    startStep("wait-export-completed");
    await expect(job.getByRole("status")).toHaveText("Completed", { timeout: 180000 });
    startStep("read-export-job-id");
    const jobId = await job.getAttribute("data-export-job-id");
    startStep("open-export");
    await page.getByRole("button", { name: "Open export", exact: true }).click();
    const video = page.getByLabel("Rendered export");
    startStep("export-video-visible");
    await expect(video).toBeVisible();
    startStep("play-export");
    await video.evaluate(async (n) => {
      const v = n as HTMLVideoElement;
      v.muted = true;
      await v.play();
    });
    startStep("wait-export-playback");
    await expect
      .poll(() => video.evaluate((n) => (n as HTMLVideoElement).currentTime))
      .toBeGreaterThan(0.5);
    startStep("seek-export");
    await video.evaluate((n) => {
      const v = n as HTMLVideoElement;
      v.pause();
      v.currentTime = 9;
    });
    await page.waitForTimeout(200);
    startStep("export-playback-screenshot");
    await page.screenshot({
      path: path.join(publicDir, "caption-playback.png"),
      fullPage: true,
      mask: [page.locator("header .text-muted")],
    });
    startStep("download-trigger");
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download MP4", exact: true }).click();
    startStep("wait-download");
    const file = await download;
    startStep("save-download");
    await file.saveAs(path.join(privateDir, "caption-export.mp4"));
    startStep("download-check");
    expect(await file.failure()).toBeNull();
    startStep("write-browser-result");
    await writeFile(
      path.join(privateDir, "browser-result.json"),
      JSON.stringify(
        {
          status: "PASS",
          projectId,
          timelineId,
          jobId,
          stateSha256: savedHash,
          sourceSha256: document.source.sha256,
          wordTupleSha256: tupleHash,
          wordCount: words.length,
          blocks: caption.blocks.length,
          actualUpload: true,
          actualAnalysis: true,
          actualTool: true,
          persistedAndReloaded: true,
          actualUndo: true,
          actualRender: true,
          actualPlayback: true,
          actualDownload: true,
          mockData: false,
          caption,
          timeline: saved.timeline,
          model,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  } catch (error) {
    const diagnostics = sanitizeCaptionDiagnostics({
      lastStartedStep,
      failedStep: lastStartedStep,
      failureCategory: captionFailureCategory(error, timelineReadStatus, currentStepSawPageError),
      ...lastFailedRequest,
      pagePath: captionPagePath(page.url(), baseURL),
    });
    await writeFile(path.join(privateDir, "browser-error.txt"), String(error), { mode: 0o600 });
    await writeFile(
      path.join(privateDir, "browser-result.json"),
      JSON.stringify({ status: "FAIL", phase, diagnostics }) + "\n",
    );
  }
  // The original assertion operands/cause remain only in the private error file.
  throw new Error(`Caption browser proof failed at ${phase}; private details are not published.`);
});
