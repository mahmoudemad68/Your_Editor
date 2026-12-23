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
 * with the exported file, because browser code may not start FFmpeg. `sourceTime` is the source
 * position in seconds that a frame shows, or null where the timeline is empty.
 */
export async function capturePreviewFrames(
  page: Page,
  frames: readonly number[],
  sourceTime: (frame: number) => number | null,
  file: (frame: number) => string,
) {
  await expect(canvas(page)).toBeVisible({ timeout: 30_000 });
  // The safe-zone guide is an overlay of the editor, not part of the picture.
  await page.getByRole("button", { name: "Guide: on" }).click();
  for (const frame of frames) {
    await showFrame(page, frame);
    const expected = sourceTime(frame);
    const arrived = () =>
      canvas(page)
        .locator("video")
        .evaluateAll(
          (videos, time) =>
            time === null
              ? videos.length === 0
              : videos.length === 1 &&
                (videos as HTMLVideoElement[]).every(
                  (v) => !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - time) < 0.01,
                ),
          expected,
        );
    // A finished seek can take a moment to reach the screen: after the video has arrived, wait for
    // two equal pictures in a row.
    let previous = "";
    await expect
      .poll(
        async () => {
          if (!(await arrived())) {
            previous = "";
            return false;
          }
          const picture = (await canvas(page).screenshot({ path: file(frame) })).toString("base64");
          const still = picture === previous;
          previous = picture;
          return still;
        },
        { timeout: 15_000, intervals: [250], message: `preview frame ${frame}` },
      )
      .toBe(true);
  }
}
