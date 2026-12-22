import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { analysisFixture } from "../src/analysis-test-fixture";
import { editorArabicCopy } from "../src/presentation/editor/copy";

const { buildDerivativePreset } = createRequire(__filename)(
  "../../../packages/media-core/dist/index.js",
) as {
  buildDerivativePreset(
    input: string,
    output: string,
    plan: { variant: "proxy"; parameters: Record<string, unknown> },
  ): readonly string[];
};

const MEDIA = "018f6b6e-7c3a-7b2c-8d3e-9c0b1a2d3e4f";
const FRAMES = 100;
const FPS = 30;
let proxy: Buffer;

function ffmpeg(args: readonly string[]) {
  const result = spawnSync("ffmpeg", args, { encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr || result.error}`);
}

// A numbered source goes through the production proxy recipe. Each frame shows its own index as
// eight black or white columns, lowest bit first, so the browser's picture can be read back.
test.beforeAll(() => {
  const directory = mkdtempSync(join(tmpdir(), "us211-"));
  try {
    const source = join(directory, "source.mp4");
    const output = join(directory, "proxy.mp4");
    const seconds = FRAMES / FPS;
    ffmpeg([
      ...["-v", "error", "-y", "-f", "lavfi"],
      ...["-i", `color=black:size=320x180:rate=${FPS}`],
      ...["-vf", "geq=lum='16+219*mod(floor(N/pow(2,floor(X/40))),2)':cb=128:cr=128"],
      ...["-frames:v", String(FRAMES), "-pix_fmt", "yuv420p", source],
    ]);
    ffmpeg(
      buildDerivativePreset(source, output, {
        variant: "proxy",
        parameters: { sourceDurationUs: String(Math.floor(seconds * 1_000_000)) },
      }),
    );
    proxy = readFileSync(output);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.beforeEach(async ({ request }) => {
  expect((await request.post("http://127.0.0.1:3032/reset")).ok()).toBe(true);
});

/** Opens a real project's media page. Only the source's API answers and bytes are supplied. */
async function openSource(page: Page, locale: "en" | "ar" = "en") {
  await page.goto("/sign-up");
  await page.getByLabel("Email", { exact: true }).fill("player@example.test");
  await page.getByLabel("Password", { exact: true }).fill("correct-horse-battery");
  await page.getByRole("button", { name: "Sign up", exact: true }).click();
  await page.getByRole("button", { name: "Create project", exact: true }).first().click();
  await page.getByLabel("Project name", { exact: true }).fill("Frame check");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const target = (await page
    .getByRole("link", { name: "Open project" })
    .getAttribute("href"))!.split("?")[0]!;
  const projectId = target.split("/").at(-1)!;
  const state = {
    id: MEDIA,
    kind: "video",
    displayFilename: "numbered.mp4",
    duration: String(Math.floor((FRAMES / FPS) * 1_000_000)),
    inspectionStatus: "completed",
    validationStatus: "validated",
    rejectionCode: null,
    rejectionMessage: null,
    inspectionError: null,
  };
  const api = `**/api/projects/${projectId}/media`;
  const reply = (data: unknown) => ({ json: { ok: true, data } });
  const signed: string[] = [];
  await page.route(api, (route) =>
    route.fulfill(
      reply([
        { ...state, createdAt: "1", previews: { proxy: true, poster: false, sprite: false } },
      ]),
    ),
  );
  await page.route(`${api}/${MEDIA}`, (route) =>
    route.fulfill(
      reply({
        ...state,
        projectId,
        ...{ container: "mp4", videoCodec: "h264", audioCodec: null, streams: [] },
        ...{ width: 320, height: 180, displayWidth: 320, displayHeight: 180, rotation: 0 },
        ...{ frameRateNumerator: "30", frameRateDenominator: "1", frameRateMode: "constant" },
        ...{ colorSpace: null, audioChannels: null, sampleRate: null },
      }),
    ),
  );
  await page.route(`${api}/${MEDIA}/preview`, (route) => {
    signed.push(`/__proxy.mp4?signature=${signed.length + 1}`);
    return route.fulfill(
      reply({
        expiresInSeconds: 900,
        proxy: { available: true, url: signed.at(-1) },
        poster: { available: false, url: null },
        sprite: { available: false, url: null, layout: null },
      }),
    );
  });
  await page.route(`${api}/${MEDIA}/analysis`, (route) =>
    route.fulfill(reply({ ...analysisFixture("1.2.0"), mediaAssetId: MEDIA })),
  );
  // Same origin so the canvas may read the picture; ranges as object storage answers them.
  await page.route("**/__proxy.mp4*", (route) => {
    const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "bytes=0-")!;
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : proxy.length - 1;
    return route.fulfill({
      status: 206,
      contentType: "video/mp4",
      headers: {
        "accept-ranges": "bytes",
        "content-range": `bytes ${start}-${end}/${proxy.length}`,
      },
      body: proxy.subarray(start, end + 1),
    });
  });
  if (locale === "ar")
    await page
      .context()
      .addCookies([{ name: "editagent_locale", value: "ar", url: "http://127.0.0.1:3030" }]);
  await page.goto(`${target}/media/${MEDIA}`);
  await expect(page.locator("video")).toBeVisible();
  await expect(page.getByRole("slider")).toBeEnabled();
  return { signed };
}

/** The frame index in the picture, in the timecode, and on the scrubber, plus currentTime. */
function observe(page: Page) {
  return page.locator("video").evaluate((video: HTMLVideoElement) => {
    const player = video.closest("section")!;
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext("2d")!;
    context.drawImage(video, 0, 0, 320, 180);
    let picture = 0;
    for (let bit = 0; bit < 8; bit++)
      if (context.getImageData(bit * 40 + 20, 90, 1, 1).data[0]! > 127) picture += 2 ** bit;
    const [hours, minutes, seconds, frames] = player
      .querySelector("[data-current-time]")!
      .textContent.split(":")
      .map(Number) as [number, number, number, number];
    return {
      picture: video.seeking ? -1 : picture,
      timecode: ((hours * 60 + minutes) * 60 + seconds) * 30 + frames,
      scrubber: Number(player.querySelector<HTMLInputElement>("input[type=range]")!.value),
      currentTime: video.currentTime,
    };
  });
}

async function expectFrame(page: Page, index: number) {
  await expect
    .poll(async () => {
      const { currentTime, ...shown } = await observe(page);
      return { ...shown, media: Math.floor(currentTime * FPS) };
    })
    .toEqual({ picture: index, timecode: index, scrubber: index, media: index });
}

test("US-211 AC1: each step shows exactly the next proxy frame, up to both ends", async ({
  page,
}) => {
  await openSource(page);
  await expect(page.locator("[data-duration]")).toHaveText("00:00:03:10");
  await expectFrame(page, 0);
  const next = page.getByRole("button", { name: "Next frame" });
  const previous = page.getByRole("button", { name: "Previous frame" });
  // Crosses a keyframe (every 30 frames) in both directions.
  for (let index = 1; index <= 35; index++) {
    await next.click();
    await expectFrame(page, index);
  }
  for (let index = 34; index >= 25; index--) {
    await previous.click();
    await expectFrame(page, index);
  }
  const slider = page.getByRole("slider");
  await slider.press("End");
  await expectFrame(page, FRAMES - 1);
  await next.click();
  await expectFrame(page, FRAMES - 1);
  await previous.click();
  await expectFrame(page, FRAMES - 2);
  await slider.press("Home");
  await expectFrame(page, 0);
  await previous.click();
  await expectFrame(page, 0);
});

test("US-211: keyboard shortcuts work in the player and the paused frame is the shown one", async ({
  page,
}) => {
  await openSource(page);
  const slider = page.getByRole("slider");
  await slider.focus();
  await page.keyboard.press("Period");
  await expectFrame(page, 1);
  await page.keyboard.press("Shift+Period");
  await expectFrame(page, 11);
  await page.keyboard.press("Comma");
  await expectFrame(page, 10);
  await page.keyboard.press("ArrowRight");
  await expectFrame(page, 11);
  // Many steps in one task: the last request wins, with none lost.
  await slider.evaluate((element) => {
    for (let index = 0; index < 20; index++)
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key: ".", code: "Period", bubbles: true, cancelable: true }),
      );
  });
  await expectFrame(page, 31);

  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(async () => (await observe(page)).timecode).toBeGreaterThan(40);
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const shown = await observe(page);
      return shown.picture - shown.timecode;
    })
    .toBe(0);
  const paused = (await observe(page)).timecode;
  await page.keyboard.press("Period");
  await expectFrame(page, paused + 1);

  // Plays to the end, rests on the last frame, and starts again from the first.
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(async () => (await observe(page)).timecode).toBe(FRAMES - 1);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await observe(page)).timecode).toBeLessThan(FRAMES - 10);
});

test("US-211: captions toggle, and a refreshed link keeps the frame", async ({ page }) => {
  const { signed } = await openSource(page);
  const mode = () =>
    page.locator("video").evaluate((video: HTMLVideoElement) => video.textTracks[0]?.mode);
  const captions = page.getByRole("button", { name: "Source captions" });
  await expect(captions).toHaveAttribute("aria-pressed", "false");
  await captions.click();
  await expect(captions).toHaveAttribute("aria-pressed", "true");
  expect(await mode()).toBe("showing");
  await page.getByRole("slider").focus();
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("Shift+Period");
  await expectFrame(page, 20);
  await page.getByRole("button", { name: "Refresh source preview" }).click();
  await expect(page.locator("video")).toHaveAttribute("src", signed.at(-1)!);
  await expect.poll(() => signed.length).toBeGreaterThan(1);
  await expectFrame(page, 20);
  expect(await mode()).toBe("showing");
});

test("US-211: Arabic keeps the time axis left to right without overflow at 320px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await openSource(page, "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const slider = page.getByRole("slider", { name: editorArabicCopy["Current time"] });
  await expect(slider).toHaveCSS("direction", "ltr");
  await slider.press("ArrowRight");
  await expectFrame(page, 1);
  const left = async (name: string) =>
    (await page.getByRole("button", { name, exact: true }).boundingBox())!.x;
  expect(await left(editorArabicCopy["Previous frame"])).toBeLessThan(
    await left(editorArabicCopy["Next frame"]),
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
});
