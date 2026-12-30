import { test, expect, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseMediaAnalysis, platformPresets } from "@editagent/schemas";
import type { AgentRunRecord } from "../src/agent-run-contract";
import type { EditorTimeline } from "../src/editor-contract";

const root = path.resolve(__dirname, "../../..");
const privateDir = path.join(root, ".local/reel-private");
const fixtureDir = path.join(root, "tests/fixtures/podcast");
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const spoken = (words: readonly { text: string }[]) =>
  words.flatMap((word) => wordsOf(word.text)).join(" ");
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));
/** The reader of a handed-over file never sees half of it. */
async function publish(name: string, value: unknown) {
  const file = path.join(privateDir, name);
  await writeFile(`${file}.tmp`, JSON.stringify(value));
  await rename(`${file}.tmp`, file);
}

/** The stored result of the analyzers, once the transcript and the audio section are complete. */
async function analysis(page: Page, project: string, media: string) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const response = await page.request.get(`/api/projects/${project}/media/${media}/analysis`);
    expect(response.ok()).toBe(true);
    const { source, sections } = parseMediaAnalysis((await response.json()).data),
      { transcript, audio } = sections;
    if (transcript.status === "completed" && audio.status === "completed")
      return {
        source,
        model: transcript.provenance.model?.name,
        silence: audio.data.silence,
        words: transcript.data.segments.flatMap((segment) => segment.words),
      };
    if (Date.now() > deadline)
      throw new Error(`The transcript is ${transcript.status}, the audio ${audio.status}.`);
    await page.waitForTimeout(500);
  }
}

/**
 * US-321. Real browser, API, workers, Small ASR, agent loop, tools and renderer. Only the replies of
 * the language model come from a cassette. No route mock, database insert or fake job in this file.
 */
test("wizard → footage → agent run on the cassette → render → a compliant Reel", async ({
  page,
}) => {
  const startedAt = Date.now();
  await mkdir(privateDir, { recursive: true });
  const fixture = (await readJson(path.join(fixtureDir, "manifest.json"))) as {
      file: string;
      durationUs: number;
      sentences: string[];
    },
    cassette = (await readJson(path.join(fixtureDir, "reel-45s.cassette.json"))) as {
      configuration: {
        creator: { request: string };
        shortForm: { target: { platform: string; durationUs: string } };
      };
      reading: { reply: { platform: string; durationSeconds: number } };
      scores: { text: string; relevance: number; hook: number }[];
    };
  const { reply } = cassette.reading,
    { request: prompt } = cassette.configuration.creator,
    { target } = cassette.configuration.shortForm,
    preset = platformPresets.find((p) => p.id === reply.platform)!;
  // The report shows these. They hold counts, times, codes and hashes, never what was said.
  const measured: Record<string, unknown> = {};
  let phase = "";
  const enter = async (next: string) => {
    phase = next;
    // Written first, so that a test that runs out of time still names its phase.
    await publish("browser-result.json", { status: "FAIL", phase, ...measured });
  };
  try {
    await enter("authentication");
    await page.goto("/sign-up");
    await page.getByLabel("Email", { exact: true }).fill(`reel-${randomUUID()}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill(`Test-only-${randomUUID()}!`);
    await page.getByRole("button", { name: "Sign up", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();

    await enter("wizard");
    await page.goto("/projects/new");
    const next = page.getByRole("button", { name: "Next", exact: true });
    await page.getByLabel("Project name").fill("Podcast to Reel");
    await next.click();
    // Another platform first, so the choice is an action and not the default.
    await page.getByLabel("Platform", { exact: true }).selectOption("landscape");
    await page.getByLabel("Platform", { exact: true }).selectOption(preset.id);
    await expect(page.getByLabel("Aspect ratio", { exact: true })).toHaveValue(preset.aspect);
    await page
      .getByLabel("Target duration", { exact: true })
      .selectOption(String(reply.durationSeconds));
    await next.click();
    await page.getByLabel("Editing prompt").fill(prompt);
    await next.click();
    await expect(
      page.getByText(
        `${preset.names[0]} · Vertical ${preset.aspect} · ${reply.durationSeconds} seconds`,
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await expect(page.locator("#media-file")).toBeAttached();
    // What the wizard keeps for the run. It is handed to the agent below, unchanged.
    const draft = (await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) =>
        k.startsWith("editagent.new-project-draft"),
      );
      return JSON.parse(localStorage.getItem(key ?? "") ?? "null");
    })) as { projectId: string; prompt: string; brief: Record<string, unknown> };
    expect(draft.brief).toEqual({
      platform: preset.id,
      aspectRatio: preset.aspect,
      durationSeconds: reply.durationSeconds,
    });
    const { projectId } = draft;

    await enter("upload-inspection");
    await page.locator("#media-file").setInputFiles(path.join(privateDir, fixture.file));
    const readiness = page.getByRole("region", { name: "Before the AI edit starts" }),
      check = (name: string) => readiness.getByRole("listitem").filter({ hasText: name });
    await expect(check("Video checked and prepared")).toContainText("Done", { timeout: 90_000 });

    await enter("source-analysis");
    await expect(check("Speech analysed")).toContainText("Done", { timeout: 180_000 });
    // Silence is measured by jobs of their own, which may end after the transcript.
    await expect(check("Silence measured")).toContainText("Done", { timeout: 120_000 });
    await expect(readiness.getByRole("status")).toHaveText("Your footage is ready.");
    const editor = page.getByRole("link", { name: "Open editor", exact: true }),
      mediaId = new URL((await editor.getAttribute("href"))!, page.url()).searchParams.get(
        "media",
      )!,
      heard = await analysis(page, projectId, mediaId);
    measured.words = heard.words.length;
    expect(heard.source.durationUs).toBe(String(fixture.durationUs));
    expect(heard.model).toBe("faster-whisper-small");
    // The cleanup stage needs the silence measurement as evidence.
    expect(heard.silence).toBeDefined();
    const expected = wordsOf(fixture.sentences.join(" ")),
      left = wordsOf(spoken(heard.words)),
      total = left.length;
    const common = expected.filter((word) => {
      const at = left.indexOf(word);
      if (at >= 0) left.splice(at, 1);
      return at >= 0;
    }).length;
    measured.commonWords = common;
    // The model may hear a word differently on another processor. A lost sentence is more than that.
    expect((2 * common) / (expected.length + total)).toBeGreaterThan(0.93);

    // The live web app has no planner, so the wizard ends here and says so. When it can start a
    // prompt run, this fails: replace the admission below with the "Start AI edit" button.
    await enter("wizard-planner-boundary");
    await expect(page.getByText("The AI planner is not configured", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Start AI edit", exact: true })).toHaveCount(0);

    await enter("timeline");
    await editor.click();
    await page.getByRole("button", { name: "Create timeline from video", exact: true }).click();
    const region = page.getByRole("region", { name: "Timeline", exact: true });
    await expect(region).toBeVisible();
    const timelineId = (await region.getAttribute("data-timeline-id"))!,
      stateSha256 = (await region.getAttribute("data-timeline-sha256"))!;

    // The request of the web app's own run command, through its route and with its session.
    await enter("run-admission");
    const csrf = (await page.context().cookies()).find((c) => c.name === "editagent_csrf");
    const admitted = await page.request.post(`/api/projects/${projectId}/agent-runs`, {
      headers: { "x-editagent-csrf": decodeURIComponent(csrf!.value) },
      data: {
        idempotencyKey: randomUUID(),
        timelineId,
        stateSha256,
        targetPlatform: target.platform,
        targetDurationUs: target.durationUs,
      },
    });
    expect(admitted.ok()).toBe(true);
    const runId = ((await admitted.json()).data as AgentRunRecord).id;
    // The driver binds the cassette to this run and starts the packaged worker.
    await publish("admission.json", { projectId, runId, prompt: draft.prompt, brief: draft.brief });

    await enter("agent-edit");
    await page.goto(`/projects/${projectId}/runs/${runId}`);
    const read = async () => {
      const response = await page.request.get(`/api/projects/${projectId}/agent-runs/${runId}`);
      expect(response.ok()).toBe(true);
      const run = (await response.json()).data as AgentRunRecord,
        planning = "planning" in run ? run.planning : null;
      measured.runState = run.state;
      measured.stopReason = planning?.stopReason ?? run.stopReason;
      return { run, planning };
    };
    /** Waits for a state. A run that ended elsewhere will not reach it. */
    const reach = async (states: readonly string[], timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const { run } = await read();
        if (states.includes(run.state)) return;
        if (["Completed", "Failed", "Cancelled"].includes(run.state) || Date.now() > deadline)
          throw new Error(`The run is ${run.state}, not ${states.join(" or ")}.`);
        await page.waitForTimeout(500);
      }
    };
    await reach(["Rendering", "Evaluating", "Completed"], 120_000);

    await enter("render");
    const renderStartedAt = Date.now();
    await reach(["Completed"], 420_000);
    measured.renderMs = Date.now() - renderStartedAt;

    await enter("run-outcome");
    const { run, planning } = await read(),
      jobId = planning?.renderJobId;
    expect(run.stopReason).toBeNull();
    expect(jobId).toBeTruthy();
    const skipped = planning && "skippedStages" in planning ? (planning.skippedStages ?? []) : [];
    measured.skippedStages = skipped;
    // Highlights, reframe and captions ran. The speaker never hesitates, so there is no cleanup.
    // Loudness has no timeline step yet; the driver checks it as soon as this stage is not skipped.
    expect(skipped.filter(({ stage }) => stage !== "audio")).toEqual([
      { stage: "cleanup", reason: "nothing_to_remove" },
    ]);
    // The live view reached the same end from its event stream, without a reload.
    const steps = page.getByRole("region", { name: "Steps", exact: true });
    for (const tool of ["select-highlights", "reframe-video", "add-caption"])
      await expect(steps.getByText(`editing.${tool}`)).toBeVisible();
    await expect(page.getByRole("region", { name: "Result", exact: true })).toBeVisible();
    await expect(page.getByText("This run did not finish")).toHaveCount(0);

    await enter("preset-compliance");
    const saved = await page.request.get(`/api/projects/${projectId}/editor/${timelineId}`);
    expect(saved.ok()).toBe(true);
    const { timeline, stateSha256: editedSha256 } = (await saved.json()).data as EditorTimeline,
      { composition } = timeline;
    expect(editedSha256).not.toBe(stateSha256);
    // What the render worker measured in the file. The web app has no route for it, so this asks the
    // API directly, with the session of the browser.
    const answer = await page.request.get(
      `${process.env.REEL_DEMO_API_URL}/projects/${projectId}/exports/${jobId}/validation`,
    );
    expect(answer.ok()).toBe(true);
    const rendered = (await answer.json()) as {
        durationUs: string;
        videoFrames: number;
        audioPresent: boolean;
        timelineSha256: string;
        artifactSha256: string;
        width: number;
        height: number;
      },
      durationUs = Number(rendered.durationUs),
      targetUs = reply.durationSeconds * 1e6;
    Object.assign(measured, {
      width: rendered.width,
      height: rendered.height,
      renderedDurationUs: durationUs,
      videoFrames: rendered.videoFrames,
    });
    expect(rendered.timelineSha256).toBe(editedSha256);
    for (const size of [composition, rendered])
      expect([size.width, size.height]).toEqual([preset.width, preset.height]);
    // The 10% of SRS section 9 around the requested length, and the cap of the platform.
    expect(Math.abs(durationUs - targetUs)).toBeLessThanOrEqual(targetUs / 10);
    expect(durationUs).toBeLessThanOrEqual(Number(preset.maxDurationUs));
    expect(Math.abs(durationUs - Number(composition.durationUs))).toBeLessThan(100_000);
    expect(rendered.audioPresent).toBe(true);

    await enter("selected-speech-and-captions");
    const clips = timeline.tracks
        .flatMap((track) => track.clips)
        .sort((a, b) => Number(a.timelineStartUs) - Number(b.timelineStartUs)),
      kept = clips.flatMap((clip) =>
        heard.words.filter(
          (word) =>
            Number(word.startUs) >= Number(clip.inPoint) &&
            Number(word.endUs) <= Number(clip.outPoint),
        ),
      ),
      text = spoken(kept);
    measured.clips = clips.length;
    measured.keptWords = kept.length;
    const best = [...cassette.scores].sort((a, b) => b.hook - a.hook)[0]!,
      worst = [...cassette.scores].sort((a, b) => a.relevance - b.relevance)[0]!;
    // The scores decided the edit: it opens with the best hook and leaves out the worst sentence.
    expect(text.startsWith(wordsOf(best.text).slice(0, 5).join(" "))).toBe(true);
    expect(text).not.toContain(wordsOf(worst.text).slice(0, 4).join(" "));
    expect(timeline.captionsV1).toHaveLength(1);
    const caption = timeline.captionsV1![0]!,
      captioned = new Set(
        caption.blocks.flatMap((block) => block.lines.flat()).map((word) => word.startUs),
      );
    expect(caption.style.preset).toBe("vertical");
    expect(kept.filter((word) => !captioned.has(word.startUs))).toEqual([]);

    await enter("playback-download");
    const video = page.getByLabel("Rendered export");
    await expect(video).toBeVisible();
    await video.evaluate(async (node) => {
      const player = node as HTMLVideoElement;
      player.muted = true;
      await player.play();
    });
    await expect
      .poll(() => video.evaluate((node) => (node as HTMLVideoElement).currentTime > 0.5))
      .toBe(true);
    await video.evaluate((node) => (node as HTMLVideoElement).pause());
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download MP4", exact: true }).click();
    const file = await download,
      exported = path.join(privateDir, "reel-export.mp4");
    await file.saveAs(exported);
    expect(await file.failure()).toBeNull();
    const sha256 = createHash("sha256")
      .update(await readFile(exported))
      .digest("hex");
    expect(sha256).toBe(rendered.artifactSha256);

    // For the independent check of the file. The timeline stays private: it holds the captions.
    await publish("timeline.json", timeline);
    await publish("browser-result.json", {
      status: "PASS",
      ...measured,
      sourceSha256: heard.source.sha256,
      exportSha256: sha256,
      testDurationMs: Date.now() - startedAt,
    });
    return;
  } catch (error) {
    await writeFile(path.join(privateDir, "browser-error.txt"), String(error), { mode: 0o600 });
    await publish("browser-result.json", { status: "FAIL", phase, ...measured });
  }
  // The assertion and its operands stay in the private error file, as in the other proofs.
  throw new Error(`Prompt-to-reel proof failed at ${phase}; private details are not published.`);
});
