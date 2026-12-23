import { expect, type Page } from "@playwright/test";

const canvas = (page: Page) => page.locator("[data-preview-state-sha256]");

/** Moves the paused preview to a frame that is a multiple of ten, with the scrubber's own keys. */
async function showFrame(page: Page, frame: number) {
  const scrubber = page.getByRole("slider", { name: "Timeline scrubber" });
  await scrubber.press("Home");
  for (let at = 0; at < frame; at += 10) await scrubber.press("Shift+ArrowRight");
  await expect(scrubber).toHaveValue(String(frame));
}

/**
 * Saves a picture of the preview at each frame. `tools/render/preview-frames.mjs` compares them
 * with the exported file, because browser code may not start FFmpeg.
 */
export async function capturePreviewFrames(
  page: Page,
  frames: readonly number[],
  file: (frame: number) => string,
) {
  await expect(canvas(page)).toBeVisible({ timeout: 30_000 });
  // The safe-zone guide is an overlay of the editor, not part of the picture.
  await page.getByRole("button", { name: "Guide: on" }).click();
  for (const frame of frames) {
    await showFrame(page, frame);
    // A seek shows once the browser has decoded it: wait until the picture is loaded and still.
    let previous = "";
    await expect
      .poll(
        async () => {
          const settled = await canvas(page)
            .locator("video")
            .evaluateAll((videos) =>
              (videos as HTMLVideoElement[]).every((v) => !v.seeking && v.readyState >= 2),
            );
          const picture = (await canvas(page).screenshot({ path: file(frame) })).toString("base64");
          const still = settled && picture === previous;
          previous = picture;
          return still;
        },
        { timeout: 15_000, intervals: [250], message: `preview frame ${frame}` },
      )
      .toBe(true);
  }
}
