/**
 * Shows one saved timeline twice: in the editor's Remotion Player, in Chrome and on the production
 * web build, and as a file rendered by the render worker's own bundle. Only the API and the object
 * storage are stand-ins, on loopback.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "../../..");
const web = path.join(root, "apps/web");
const worker = path.join(root, "workers/render-worker");
const webRequire = createRequire(path.join(web, "package.json"));
const workerRequire = createRequire(path.join(worker, "package.json"));

const chrome = () => process.env.PLAYWRIGHT_CHROME_EXECUTABLE ?? "/opt/google/chrome/chrome";
export const id = (n) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;
const PROJECT = id(1);
const SETTLED_MS = 2_000;

/**
 * A saved timeline with one source. `cuts` lists `[start, in, out]` in microseconds.
 */
export function savedTimeline({ cuts, fps = 30, kind = "video", width = 640, height = 360 }) {
  const [start, from, to] = cuts.at(-1);
  return {
    id: id(2),
    projectId: PROJECT,
    createdAt: "0",
    composition: {
      width,
      height,
      durationUs: String(start + to - from),
      frameRate: { numerator: String(fps), denominator: "1" },
    },
    sources: [{ id: id(3), kind, durationUs: "4000000" }],
    tracks: [
      {
        id: id(4),
        timelineId: id(2),
        kind: "video",
        transitions: [],
        clips: cuts.map(([at, inPoint, outPoint], index) => ({
          id: id(10 + index),
          trackId: id(4),
          kind: "video",
          inPoint: String(inPoint),
          outPoint: String(outPoint),
          timelineStartUs: String(at),
          sourceId: id(3),
          text: null,
          componentId: null,
          opacity: 1,
          volumeDb: 0,
          effects: [],
        })),
      },
    ],
  };
}

async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

/** The API that the web server asks, and the storage that the browser reads. */
async function services(timeline, media, sourceFps) {
  const body = await readFile(media);
  const absent = { available: false, url: null };
  const image = timeline.sources[0].kind === "image";
  const mime = image ? "image/png" : "video/mp4";
  const api = await listen((request, response) => {
    const { pathname } = new URL(request.url, "http://loopback");
    if (pathname === "/media-file") {
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Number(range[2]) : body.length - 1;
      response.writeHead(range ? 206 : 200, {
        "Content-Type": mime,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${body.length}` } : {}),
      });
      response.end(body.subarray(start, end + 1));
      return;
    }
    const project = `/projects/${PROJECT}`;
    const link = { available: true, url: `${api.url}/media-file` };
    const answers = {
      "/auth/me": { id: id(9), email: "parity@example.test" },
      "/projects": { projects: [{ id: PROJECT, name: "Parity", role: "owner" }] },
      [`${project}/media`]: { media: [] },
      [`${project}/timelines/${timeline.id}`]: { timeline, stateSha256: "a".repeat(64) },
      [`${project}/media/${id(3)}/preview`]: {
        expiresInSeconds: 900,
        frameRate: image ? null : { numerator: String(sourceFps), denominator: "1" },
        image: image ? link : absent,
        proxy: image ? absent : link,
        poster: absent,
        sprite: { ...absent, layout: null },
      },
    };
    const answer = answers[pathname];
    response.writeHead(answer ? 200 : 404, { "Content-Type": "application/json" });
    response.end(JSON.stringify(answer ?? { code: "not_found" }));
  });
  return api;
}

async function webServer(apiUrl) {
  // A free port: Next.js does not report which one it chose for port 0.
  const probe = await listen(() => {});
  const url = probe.url;
  probe.server.close();
  await once(probe.server, "close");
  const child = spawn(
    process.execPath,
    [
      webRequire.resolve("next/dist/bin/next"),
      ...["start", "--hostname", "127.0.0.1", "--port", new URL(url).port],
    ],
    { cwd: web, env: { ...process.env, API_BASE_URL: apiUrl }, stdio: "ignore" },
  );
  const exited = once(child, "exit");
  const close = async () => {
    child.kill();
    await exited;
  };
  const deadline = Date.now() + 30_000;
  for (;;) {
    const ready = await fetch(`${url}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return { url, close };
    if (Date.now() > deadline || child.exitCode !== null) {
      await close();
      throw new Error("The web server did not start.");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Opens the timeline in the editor of the production web build and passes the page to `use`. `media` is what the API gives the browser: the picture proxy of a video,
 * or a still picture. `sourceFps` is the rate that the API reports for the original of a proxy.
 */
export async function withPlayer(timeline, media, sourceFps, use) {
  const { chromium } = webRequire("@playwright/test");
  const api = await services(timeline, media, sourceFps);
  let site, browser;
  try {
    site = await webServer(api.url);
    browser = await chromium.launch({ executablePath: chrome(), args: ["--no-sandbox"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${site.url}/projects/${PROJECT}/editor?timeline=${timeline.id}`);
    return await use(page);
  } finally {
    await browser?.close();
    await site?.close();
    api.server.closeAllConnections();
    api.server.close();
  }
}

/** Saves a picture of the paused preview at each frame, reached with the scrubber's own keys. */
export async function capturePlayer(timeline, media, frames, file, sourceFps) {
  await withPlayer(timeline, media, sourceFps, async (page) => {
    const canvas = page.locator("[data-preview-state-sha256]");
    const picture = timeline.sources[0].kind === "image" ? "img" : "video";
    await canvas.locator(picture).waitFor({ timeout: 30_000 });
    // The safe-zone guide is an overlay of the editor, not part of the picture.
    await page.getByRole("button", { name: "Guide: on" }).click();
    const scrubber = page.getByRole("slider", { name: "Timeline scrubber" });
    for (const frame of frames) {
      await scrubber.press("Home");
      for (let at = 0; at < Math.floor(frame / 10); at += 1)
        await scrubber.press("Shift+ArrowRight");
      for (let at = 0; at < frame % 10; at += 1) await scrubber.press("ArrowRight");
      if ((await scrubber.inputValue()) !== String(frame))
        throw new Error(
          `The scrubber is at ${await scrubber.inputValue()}, not at frame ${frame}.`,
        );
      const settled = () =>
        canvas
          .locator(picture)
          .evaluateAll(
            (nodes) =>
              nodes.length === 1 &&
              nodes.every((node) =>
                node.tagName === "IMG"
                  ? node.complete && node.naturalWidth > 0
                  : !node.seeking && node.readyState >= 2,
              ),
          );
      // Headless Chrome can keep the last picture on screen for about a second after the video has
      // finished its seek. The picture counts once it has not changed for longer than that.
      let previous = "",
        since = Date.now();
      for (const deadline = since + 20_000; ;) {
        if (Date.now() > deadline) throw new Error(`Preview frame ${frame} did not settle.`);
        const ready = await settled();
        const shot = (await canvas.screenshot({ path: file(frame) })).toString("base64");
        if (!ready || shot !== previous) since = Date.now();
        else if (Date.now() - since > SETTLED_MS) break;
        previous = shot;
        await page.waitForTimeout(150);
      }
    }
  });
}

/** Renders the timeline from the original, with the worker's bundle, props and frame extraction. */
export async function renderTimeline(timeline, media, work, output) {
  const { openBrowser, renderMedia, selectComposition } = workerRequire("@remotion/renderer");
  const { mapTimeline, timelineCompositionProps } = workerRequire("@editagent/composition");
  const { editorPresentation } = workerRequire("@editagent/domain");
  const { startBundleServer } = workerRequire("./dist/infrastructure/local-bundle-server.js");
  const digest = createHash("sha256")
    .update(await readFile(media))
    .digest("hex");
  const asset = { name: `${digest}${path.extname(media)}` };
  await copyFile(media, path.join(work, asset.name));
  const input = {
    schemaVersion: 1,
    renderVersion: "",
    compositionId: "TimelineV1",
    correlationId: "preview-parity",
    props: { timeline, ...editorPresentation() },
  };
  const [source] = timeline.sources;
  const inputProps = timelineCompositionProps(input, mapTimeline(input), {
    assets: [{ sourceId: source.id, kind: source.kind, name: asset.name }],
    audioMix: null,
    textFaces: { captions: [], titles: [] },
  });
  const server = await startBundleServer(path.join(worker, "dist/bundle"), work, [asset]);
  let browser;
  try {
    browser = await openBrowser("chrome", { browserExecutable: chrome(), logLevel: "error" });
    const options = {
      serveUrl: server.serveUrl,
      inputProps,
      puppeteerInstance: browser,
      logLevel: "error",
    };
    await renderMedia({
      ...options,
      composition: await selectComposition({ ...options, id: "TimelineV1" }),
      outputLocation: output,
      codec: "h264",
      pixelFormat: "yuv420p",
      crf: 18,
      muted: true,
      offthreadVideoThreads: 2,
      concurrency: 1,
    });
  } finally {
    await browser?.close({ silent: true });
    await server.close();
  }
}
