/** Draws component packages (US-401) with the bundle of the render worker in the local Chrome. Only
 * the job queue, the storage and the executor image are missing. */
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const worker = path.resolve(import.meta.dirname, "../../../workers/render-worker"),
  load = createRequire(path.join(worker, "package.json")),
  inWorker = (file) => load(`./dist/infrastructure/${file}.js`),
  id = (n) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`;

export const { builtinComponents } = load("@editagent/components");
export const SIZES = Object.freeze({
  "16:9": { width: 640, height: 360 },
  "9:16": { width: 360, height: 640 },
  "1:1": { width: 480, height: 480 },
});
/** The Arabic texts of the preview gallery. A manifest has one example, and it is in English. */
export const ARABIC = JSON.parse(
  await readFile(
    path.resolve(
      import.meta.dirname,
      "../../../apps/web/src/presentation/motion-graphics/arabic-samples.json",
    ),
    "utf8",
  ),
);

/** A render job of 30 frames per second that shows the instances one after another. */
export function componentJob(
  instances,
  size,
  { fontRolesV1, background = "#5c677d", clipFrames = 30 } = {},
) {
  const at = (n) => String((n * clipFrames * 1_000_000) / 30),
    { editorPresentation } = load("@editagent/domain");
  return {
    schemaVersion: 1,
    renderVersion: "a".repeat(64),
    compositionId: "TimelineV1",
    correlationId: "component-stills",
    props: {
      ...editorPresentation(),
      background,
      timeline: {
        id: id(1),
        projectId: id(2),
        createdAt: "0",
        composition: {
          ...size,
          frameRate: { numerator: "30", denominator: "1" },
          durationUs: at(instances.length),
        },
        sources: [],
        ...(fontRolesV1 ? { fontRolesV1 } : {}),
        componentsV1: instances.map(({ name, version, props }, n) => ({
          id: id(100 + n),
          name,
          version,
          props,
        })),
        tracks: [
          {
            id: id(3),
            timelineId: id(1),
            kind: "graphics",
            transitions: [],
            clips: instances.map((_, n) => ({
              ...{ id: id(1000 + n), trackId: id(3), kind: "graphics", componentId: id(100 + n) },
              ...{ sourceId: null, text: null, effects: [], opacity: 1, volumeDb: 0 },
              ...{ timelineStartUs: at(n), inPoint: "0", outPoint: at(1) },
            })),
          },
        ],
      },
    },
  };
}

/** Opens a job in a browser of its own. `draw` writes one frame as a PNG without any loss, and
 * `drawAll` every frame, shared out to some browser tabs. It returns their files in order. */
export async function openStills(raw) {
  const { mapTimeline, plannedFaces, timelineCompositionProps } = load("@editagent/composition"),
    { openBrowser, renderFrames, renderStill, selectComposition } = load("@remotion/renderer"),
    { BUNDLED_FONTS, readBundledFont } = load("@editagent/font-core"),
    work = await mkdtemp(path.join(tmpdir(), "component-stills-"));
  let server, browser;
  const close = async () => {
    await browser?.close({ silent: true });
    await server?.close();
    await rm(work, { recursive: true, force: true });
  };
  try {
    const input = inWorker("contract").parseRenderInput(raw),
      plan = mapTimeline(input),
      // Montserrat stands in for the font that only the executor image is sure to have.
      installed = path.join(work, "installed.ttf");
    await writeFile(
      installed,
      await readBundledFont(BUNDLED_FONTS.find((font) => font.id === "montserrat")),
    );
    const textFaces = await inWorker("text-faces").planTextFaces(input, plan, [], work, installed);
    server = await inWorker("local-bundle-server").startBundleServer(
      path.join(worker, "dist/bundle"),
      work,
      plannedFaces(textFaces),
    );
    browser = await openBrowser("chrome", {
      browserExecutable: process.env.PLAYWRIGHT_CHROME_EXECUTABLE ?? "/opt/google/chrome/chrome",
      logLevel: "error",
    });
    const options = {
        serveUrl: server.serveUrl,
        inputProps: timelineCompositionProps(input, plan, {
          assets: [],
          audioMix: null,
          textFaces,
        }),
        puppeteerInstance: browser,
        logLevel: "error",
      },
      composition = await selectComposition({ ...options, id: "TimelineV1" });
    return {
      textFaces,
      draw: (frame, output) =>
        renderStill({ ...options, composition, frame, output, imageFormat: "png" }),
      drawAll: async (outputDir, concurrency = 1) => {
        await renderFrames({
          ...{ ...options, composition, outputDir, concurrency, imageFormat: "png", muted: true },
          onStart: () => undefined,
          onFrameUpdate: () => undefined,
        });
        const files = await readdir(outputDir),
          number = (file) => Number(/(\d+)\.png$/.exec(file)[1]);
        return files
          .sort((a, b) => number(a) - number(b))
          .map((file) => path.join(outputDir, file));
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
