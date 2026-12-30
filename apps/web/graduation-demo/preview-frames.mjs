import { previewCompositionProps, sourceStartFrame } from "@editagent/composition";
import { expect } from "@playwright/test";

// This is JavaScript so that `tests/integration/preview-frame-identity.test.mjs` can load it on every
// supported Node version. Node before 22.18 does not import TypeScript.

/** @typedef {import("@playwright/test").Page} Page */

const SETTLED_MS = 2_000;
/** @param {Page} page */
const canvas = (page) => page.locator("[data-preview-state-sha256]");

/**
 * Moves the paused preview to a frame that is a multiple of ten, with the scrubber's own keys.
 *
 * @param {Page} page
 * @param {number} frame
 */
async function showFrame(page, frame) {
  const scrubber = page.getByRole("slider", { name: "Timeline scrubber" });
  await scrubber.press("Home");
  for (let at = 0; at < frame; at += 10) await scrubber.press("Shift+ArrowRight");
  await expect(scrubber).toHaveValue(String(frame));
}

/**
 * Where the video of the paused preview must be at a frame, in seconds of its proxy, or null where
 * the timeline is empty. The proxy has its own frame grid, so this is not the time in the original.
 * It takes the position from the mapping that the Player seeks with. `sourceFrameRate` is the
 * constant rate of the original, as the media route reports it.
 *
 * @param {Parameters<typeof previewCompositionProps>[0]} timeline
 * @param {{ numerator: string, denominator: string }} sourceFrameRate
 * @returns {(frame: number) => number | null}
 */
export function previewTimes(timeline, sourceFrameRate) {
  const { clips, timing } = previewCompositionProps(timeline).plan;
  const { numerator, denominator } = timing.frameRate;
  const proxy = {
    name: "proxy",
    sourceFrameRate: {
      numerator: Number(sourceFrameRate.numerator),
      denominator: Number(sourceFrameRate.denominator),
    },
  };
  return (frame) => {
    const shown = clips.find(
      ({ clip, from, durationInFrames }) =>
        clip.kind === "video" && frame >= from && frame < from + durationInFrames,
    );
    if (!shown) return null;
    const at = frame - shown.from;
    return ((sourceStartFrame(shown, at, timing.frameRate, proxy) + at) * denominator) / numerator;
  };
}

/**
 * Saves a picture of the preview at each frame. `tools/render/preview-frames.mjs` compares them
 * with the exported file, because browser code may not start FFmpeg. `videoTime` is the position in
 * seconds of the video that a frame shows, or null where the timeline is empty.
 *
 * @param {Page} page
 * @param {readonly number[]} frames
 * @param {(frame: number) => number | null} videoTime
 * @param {(frame: number) => string} file
 */
export async function capturePreviewFrames(page, frames, videoTime, file) {
  await expect(canvas(page)).toBeVisible({ timeout: 30_000 });
  // The safe-zone guide is an overlay of the editor, not part of the picture.
  await page.getByRole("button", { name: "Guide: on" }).click();
  for (const frame of frames) {
    await showFrame(page, frame);
    const expected = videoTime(frame);
    const arrived = (at = expected) =>
      canvas(page)
        .locator("video")
        .evaluateAll(
          (videos, time) =>
            time === null
              ? videos.length === 0
              : videos.length === 1 &&
                /** @type {HTMLVideoElement[]} */ (videos).every(
                  (v) => !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - time) < 0.01,
                ),
          at,
        );
    // Chrome can keep the last picture on screen for about a second after the video has finished its
    // seek. The picture counts once it has not changed for longer than that.
    let previous = "",
      since = Date.now();
    await expect
      .poll(
        async () => {
          const ready = await arrived();
          const picture = (await canvas(page).screenshot({ path: file(frame) })).toString("base64");
          if (!ready || picture !== previous) since = Date.now();
          previous = picture;
          return Date.now() - since > SETTLED_MS;
        },
        { timeout: 15_000, intervals: [250], message: `preview frame ${frame}` },
      )
      .toBe(true);
    // The check above must be able to fail: it has to reject the frames on both sides.
    if (expected !== null)
      for (const neighbour of [frame - 1, frame + 1])
        expect(await arrived(videoTime(neighbour)), `preview frame ${frame}`).toBe(false);
  }
}
