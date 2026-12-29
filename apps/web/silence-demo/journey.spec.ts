import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseMediaAnalysis } from "@editagent/schemas";
import type { EditorTimeline } from "../src/editor-contract";
import type { ConfirmedSilence, SilenceProposal } from "../src/silence-contract";

const root = path.resolve(__dirname, "../../..");
const privateDir = path.join(root, ".local/silence-private");
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

async function upload(page: Page, file: string) {
  await page.locator("#media-file").setInputFiles(file);
  const card = page
    .getByRole("region", { name: "Media Library" })
    .getByRole("article", { name: path.basename(file) });
  await expect(card.getByText("Ready", { exact: true })).toBeVisible({ timeout: 60_000 });
  return { card, id: (await card.getAttribute("data-library-media-id"))! };
}

/** Waits for the stored result of the transcript, silence and speech analyzers of one video. */
async function analysis(page: Page, project: string, media: string) {
  const deadline = Date.now() + 100_000;
  while (Date.now() < deadline) {
    const response = await page.request.get(`/api/projects/${project}/media/${media}/analysis`);
    if (response.ok()) {
      const { source, sections } = parseMediaAnalysis((await response.json()).data);
      const { transcript, audio } = sections;
      if (transcript.status === "completed" && audio.status === "completed")
        return {
          source,
          transcript,
          audio,
          words: transcript.data.segments.flatMap((segment) => segment.words),
        };
    }
    await page.waitForTimeout(500);
  }
  throw new Error("The analysis did not complete.");
}

/**
 * US-225. Real browser, services, Small ASR, silence and speech detection, and renderer. No route
 * mock, database insert or fake job. The creator confirms the cuts; nothing here is automatic.
 */
test("upload → analysis → review and confirm silences → render → the words are still there", async ({
  page,
}) => {
  const startedAt = Date.now();
  await mkdir(privateDir, { recursive: true });
  const fixture = JSON.parse(
    await readFile(path.join(root, "tests/fixtures/silence/manifest.json"), "utf8"),
  ) as {
    file: string;
    frameRate: number;
    durationUs: number;
    gapsUs: [number, number][];
    review: { paddingUs: number; expectedDurationUs: number; toleranceFrames: number };
    words: string[];
  };
  // Phases and measurements are safe to publish: the source is a licensed fixture.
  let phase = "authentication";
  const measured: Record<string, unknown> = {};
  try {
    await page.goto("/sign-up");
    await page.getByLabel("Email", { exact: true }).fill(`silence-${randomUUID()}@example.test`);
    await page.getByLabel("Password", { exact: true }).fill(`Test-only-${randomUUID()}!`);
    await page.getByRole("button", { name: "Sign up", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Create project", exact: true }).first().click();
    await page.getByLabel("Project name", { exact: true }).fill("Reviewed silence removal");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("link", { name: "Open project" }).click();
    await expect(page.locator("#media-file")).toBeAttached();
    const projectUrl = page.url(),
      projectId = new URL(projectUrl).pathname.split("/").pop()!;

    phase = "upload-inspection";
    const source = await upload(page, path.join(privateDir, fixture.file));

    phase = "source-analysis";
    const before = await analysis(page, projectId, source.id);
    measured.words = before.words.length;
    measured.silences = before.audio.data.silence;
    expect(before.source.durationUs).toBe(String(fixture.durationUs));
    expect(before.transcript.provenance.model?.name).toBe("faster-whisper-small");
    expect(before.words.map((word) => plain(word.text))).toEqual(fixture.words);
    expect(before.audio.data.silence).toHaveLength(fixture.gapsUs.length);
    expect(before.audio.data.speech?.speechRegions.length).toBeGreaterThan(0);

    phase = "silence-proposal";
    await source.card.getByRole("link", { name: "Edit video" }).click();
    await page.getByRole("button", { name: "Create timeline from video", exact: true }).click();
    const timeline = page.getByRole("region", { name: "Timeline", exact: true });
    await expect(timeline).toBeVisible();
    const timelineId = (await timeline.getAttribute("data-timeline-id"))!,
      original = await timeline.getAttribute("data-timeline-sha256");
    const saved = async () => {
      const response = await page.request.get(`/api/projects/${projectId}/editor/${timelineId}`);
      expect(response.ok()).toBe(true);
      return (await response.json()).data as EditorTimeline;
    };
    const proposed = page.waitForResponse((r) => r.url().includes("/silence-removals/proposal"));
    await page.getByRole("button", { name: "Silences", exact: true }).click();
    const proposal = (await (await proposed).json()).data as SilenceProposal;
    measured.cuts = proposal.cuts.map((cut) => cut.source);
    expect(proposal.paddingUs).toBe(String(fixture.review.paddingUs));
    expect(proposal.remaining).toBe(0);
    expect(proposal.cuts).toHaveLength(fixture.gapsUs.length);
    // The fixture knows where the silence is, whatever the detectors measured.
    proposal.cuts.forEach((cut, index) => {
      const [startUs, endUs] = fixture.gapsUs[index]!;
      expect(Number(cut.source.startUs)).toBeGreaterThanOrEqual(startUs);
      expect(Number(cut.source.endUs)).toBeLessThanOrEqual(endUs);
    });
    const review = page.getByRole("region", { name: "Silence review" });
    await expect(review.getByRole("checkbox", { name: /^Cut \d+ / })).toHaveCount(
      proposal.cuts.length,
    );

    phase = "creator-confirmation";
    await review.getByRole("button", { name: "Remove selected silences", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Remove the selected silences?" });
    await expect(dialog).toBeVisible();
    // Looking at the cuts and opening the dialog must not have changed anything.
    expect((await saved()).stateSha256).toBe(original);
    const confirmed = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/silence-removals"),
    );
    await dialog.getByRole("button", { name: "Remove silences", exact: true }).click();
    const edit = (await (await confirmed).json()).data as ConfirmedSilence;
    await expect(review.getByText(/^Silences removed\. Cuts: 2\./).first()).toBeVisible();
    await expect(timeline).toHaveAttribute("data-timeline-sha256", edit.stateSha256);

    phase = "saved-timeline";
    const { timeline: edited, stateSha256 } = await saved();
    const removedUs = proposal.cuts.reduce(
      (sum, { timeline: cut }) => sum + Number(cut.endUs) - Number(cut.startUs),
      0,
    );
    measured.removedUs = removedUs;
    expect(stateSha256).toBe(edit.stateSha256);
    expect(stateSha256).not.toBe(original);
    expect(edit.cutCount).toBe(proposal.cuts.length);
    expect(edit.removedUs).toBe(String(removedUs));
    expect(edited.composition.durationUs).toBe(String(fixture.durationUs - removedUs));
    const kept = edited.tracks.flatMap((track) => track.clips);
    const lost = before.words.filter(
      (word) =>
        !kept.some(
          (clip) =>
            BigInt(clip.inPoint) <= BigInt(word.startUs) &&
            BigInt(word.endUs) <= BigInt(clip.outPoint),
        ),
    );
    expect(lost).toEqual([]);

    phase = "render";
    await page.getByRole("button", { name: "Render saved timeline", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Export video" })
      .getByRole("button", { name: "Start render", exact: true })
      .click();
    const job = page.getByRole("region", { name: "Export job" });
    await expect(job.getByRole("status")).toHaveText("Completed", { timeout: 90_000 });
    const jobId = (await job.getAttribute("data-export-job-id"))!;

    phase = "rendered-duration";
    // What the render worker measured in the file. The web app has no route for it, so this asks the
    // API directly, with the session of the browser.
    const answer = await page.request.get(
      `${process.env.SILENCE_DEMO_API_URL}/projects/${projectId}/exports/${jobId}/validation`,
    );
    expect(answer.ok()).toBe(true);
    const rendered = (await answer.json()) as {
      durationUs: string;
      videoFrames: number;
      audioPresent: boolean;
      timelineSha256: string;
    };
    const durationUs = Number(rendered.durationUs),
      { expectedDurationUs, toleranceFrames } = fixture.review;
    measured.renderedDurationUs = durationUs;
    expect(rendered.timelineSha256).toBe(stateSha256);
    expect(rendered.audioPresent).toBe(true);
    expect(rendered.videoFrames).toBe(
      Math.round((Number(edited.composition.durationUs) * fixture.frameRate) / 1e6),
    );
    expect(Math.abs(durationUs - expectedDurationUs)).toBeLessThan(
      (toleranceFrames * 1e6) / fixture.frameRate,
    );

    phase = "download";
    await page.getByRole("button", { name: "Open export", exact: true }).click();
    await expect(page.getByLabel("Rendered export")).toBeVisible();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download MP4", exact: true }).click();
    const file = await download,
      exported = path.join(privateDir, "silence-export.mp4");
    await file.saveAs(exported);
    expect(await file.failure()).toBeNull();

    // The strongest proof that no word was lost: the same model has to hear them in the export.
    phase = "export-analysis";
    await page.goto(projectUrl);
    const after = await analysis(page, projectId, (await upload(page, exported)).id);
    measured.exportedWords = after.words.length;
    expect(after.words.map((word) => plain(word.text))).toEqual(fixture.words);

    await writeFile(
      path.join(privateDir, "browser-result.json"),
      JSON.stringify({
        status: "PASS",
        ...measured,
        sourceSha256: before.source.sha256,
        exportSha256: after.source.sha256,
        testDurationMs: Date.now() - startedAt,
      }),
    );
    return;
  } catch (error) {
    await writeFile(path.join(privateDir, "browser-error.txt"), String(error), { mode: 0o600 });
    await writeFile(
      path.join(privateDir, "browser-result.json"),
      JSON.stringify({ status: "FAIL", phase, ...measured }),
    );
  }
  // The assertion and its operands stay in the private error file, as in the other proofs.
  throw new Error(`Silence review proof failed at ${phase}; private details are not published.`);
});
