/**
 * US-401 AC1 and AC2, end to end. A copy of the repository gets two new folders, a component package
 * and a transition (US-403), and runs its ordinary build. The tools then list and place them, and the
 * render bundle of the worker draws them in Chrome. Only the database and the object storage are missing.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { after, before, test } from "node:test";

const root = path.resolve(import.meta.dirname, "../.."),
  id = (n) => `018f6b6e-7c3a-7000-8000-${String(n).padStart(12, "0")}`,
  [PROJECT, TIMELINE, CALLER] = [id(1), id(2), id(3)];
let copy, load;

before(async () => {
  copy = await mkdtemp(path.join(tmpdir(), "component-plugin-"));
  const skip = new Set(["coverage", ".turbo", "bundle", "dist-test"]);
  for (const item of [
    ...(await readdir(path.join(root, "packages"))).map((name) => `packages/${name}`),
    "workers/render-worker",
    "workers/media-worker/build-ffmpeg.sh",
    "tsconfig.base.json",
    "pnpm-lock.yaml",
  ])
    await cp(path.join(root, item), path.join(copy, item), {
      recursive: true,
      // The links between the packages are relative, so they stay inside the copy.
      verbatimSymlinks: true,
      filter: (source) => !skip.has(path.basename(source)),
    });
  await symlink(path.join(root, "node_modules"), path.join(copy, "node_modules"));

  // The whole change: one folder for each.
  for (const plugin of ["meter-v1", "wipe-v1"])
    await cp(
      path.join(root, "tests/fixtures/component-plugin", plugin),
      path.join(copy, "packages/components/src/plugins", plugin),
      { recursive: true },
    );
  for (const item of ["packages/components", "workers/render-worker"]) {
    const directory = path.join(copy, item),
      { scripts } = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
    execFileSync("sh", ["-c", scripts.build], {
      cwd: directory,
      env: {
        ...process.env,
        PATH: `${path.join(directory, "node_modules/.bin")}:${process.env.PATH}`,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  load = createRequire(path.join(copy, "workers/render-worker/package.json"));
});
after(() => rm(copy, { recursive: true, force: true }));

function world(frameRate = { numerator: "30", denominator: "1" }, saved = undefined) {
  const { Timeline } = load("@editagent/domain"),
    { ToolRegistry, registerComponentTools, reviewToolSurface } = load("@editagent/tool-sdk"),
    { builtinComponents } = load("@editagent/components");
  const timeline = Timeline.restore(
    saved ?? {
      id: TIMELINE,
      projectId: PROJECT,
      createdAt: "0",
      composition: { width: 640, height: 360, frameRate, durationUs: "2000000" },
      sources: [],
      tracks: [],
    },
  );
  const registry = registerComponentTools(
    new ToolRegistry(),
    { authorize: async () => undefined, timeline: async () => timeline },
    builtinComponents,
  );
  assert.deepEqual(reviewToolSurface(registry), []);
  const run = async (name, kind, input) => {
    const tool = registry.lookup(name, "1.0.0"),
      checked = registry.validate(tool, "input", input);
    const { output } = await tool.binding.tool.start(checked, {
      executionId: id(10),
      callerId: CALLER,
      projectId: PROJECT,
      resource: { kind, id: kind === "project" ? PROJECT : TIMELINE },
      signal: new globalThis.AbortController().signal,
      progress: async () => undefined,
    }).result;
    return registry.validate(tool, "output", output);
  };
  return { timeline, run };
}
const PROPS = { label: "Ag", color: "#ff0000", track: "#0000ff", heightPermille: 200 };
const placed = (change = {}) => ({
  category: "progress",
  name: "meter",
  version: "1.0.0",
  startUs: "0",
  endUs: "2000000",
  props: PROPS,
  ...change,
});
/** The render job of the editor for a saved timeline. */
const job = (timeline) => ({
  schemaVersion: 1,
  renderVersion: "a".repeat(64),
  compositionId: "TimelineV1",
  correlationId: "component-plugin",
  props: { timeline, ...load("@editagent/domain").editorPresentation() },
});

test("AC1: a new component folder is listed by the tool, with its schema", async () => {
  const { components } = await world().run("components.list-components", "project", {
    categories: ["progress", "title"],
  });
  assert.deepEqual(
    components.map(({ name, version }) => `${name}@${version}`),
    ["meter@1.0.0", "title@1.0.0"],
  );
  assert.deepEqual(Object.keys(components[0].propsSchema.properties).sort(), [
    "color",
    "heightPermille",
    "label",
    "track",
  ]);
  const catalog = JSON.parse(
    await readFile(path.join(copy, "workers/render-worker/dist/bundle/catalog.json"), "utf8"),
  );
  assert.ok(catalog.components.some(({ name }) => name === "meter"));
  const original = JSON.parse(
    await readFile(path.join(root, "workers/render-worker/dist/bundle/catalog.json"), "utf8"),
  );
  // Another set of components is another renderer, so no cached output is mistaken for it.
  assert.notEqual(catalog.renderVersion, original.renderVersion);
});

/** Renders a job with the bundle and the browser of the worker, and gives its RGB frames. */
async function draw(t, raw, pictures = {}) {
  const { mapTimeline, plannedFaces, timelineCompositionProps } = load("@editagent/composition"),
    { openBrowser, renderMedia, selectComposition } = load("@remotion/renderer"),
    inWorker = (file) => load(`./dist/infrastructure/${file}.js`);
  const input = inWorker("contract").parseRenderInput(raw),
    plan = mapTimeline(input),
    work = await mkdtemp(path.join(tmpdir(), "component-render-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const assets = await Promise.all(
    Object.entries(pictures).map(async ([sourceId, color]) => {
      const bytes = execFileSync("ffmpeg", [
          ...["-v", "error", "-f", "lavfi", "-i", `color=${color}:s=64x36`, "-frames:v", "1"],
          ...["-f", "image2pipe", "-c:v", "png", "-"],
        ]),
        name = `${createHash("sha256").update(bytes).digest("hex")}.png`;
      await writeFile(path.join(work, name), bytes);
      return { sourceId, kind: "image", name };
    }),
  );
  // Montserrat stands in for the font that only the executor image is sure to have.
  const { readBundledFont } = load("@editagent/font-core"),
    installed = path.join(work, "installed.ttf");
  await writeFile(installed, await readBundledFont(montserrat()));
  const textFaces = await inWorker("text-faces").planTextFaces(input, plan, [], work, installed);
  const server = await inWorker("local-bundle-server").startBundleServer(
    path.join(copy, "workers/render-worker/dist/bundle"),
    work,
    [...plannedFaces(textFaces), ...assets],
  );
  const output = path.join(work, "output.mp4");
  let browser;
  try {
    browser = await openBrowser("chrome", {
      browserExecutable: process.env.PLAYWRIGHT_CHROME_EXECUTABLE ?? "/opt/google/chrome/chrome",
      logLevel: "error",
    });
    const options = {
      serveUrl: server.serveUrl,
      inputProps: timelineCompositionProps(input, plan, { assets, audioMix: null, textFaces }),
      puppeteerInstance: browser,
      logLevel: "error",
    };
    await renderMedia({
      ...options,
      composition: await selectComposition({ ...options, id: "TimelineV1" }),
      outputLocation: output,
      codec: "h264",
      pixelFormat: "yuv420p",
      crf: 12,
      muted: true,
      concurrency: 1,
    });
  } finally {
    await browser?.close({ silent: true });
    await server.close();
  }
  await inWorker("probe-output").validateOutput(output, input, undefined, false);
  const pixels = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", output, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 640 * 360 * 3 * 61 },
  );
  assert.equal(pixels.length, 640 * 360 * 3 * plan.timing.durationInFrames);
  return { pixels, textFaces };
}
const montserrat = () =>
  load("@editagent/font-core").BUNDLED_FONTS.find((font) => font.id === "montserrat");

test("AC1: the render bundle draws it, frame by frame and in its own font", async (t) => {
  const { applyCommand } = load("@editagent/domain"),
    { timeline, run } = world(),
    { commands } = await run("editing.add-component", "timeline", placed()),
    saved = applyCommand(timeline, commands[0]).timeline.toSnapshot();
  const { pixels, textFaces } = await draw(t, job(saved));
  assert.deepEqual(
    textFaces.components["meter@1.0.0"].map(({ name }) => name),
    [`${montserrat().sha256}.${montserrat().format}`],
  );
  assert.equal(pixels.length, 640 * 360 * 3 * 60);
  const pixel = (frame, x, y) => [
    ...pixels.subarray(((frame * 360 + y) * 640 + x) * 3).subarray(0, 3),
  ];
  const near = (actual, expected, label) =>
    assert.ok(
      actual.every((value, i) => Math.abs(value - expected[i]) < 24),
      `${label}: ${actual}`,
    );
  // The bar has the lower fifth, and its red part grows with the frame.
  for (const [frame, x, expected] of [
    [0, 40, [0, 0, 255]],
    [29, 300, [255, 0, 0]],
    [29, 340, [0, 0, 255]],
    [59, 620, [255, 0, 0]],
  ])
    near(pixel(frame, x, 340), expected, `frame ${frame} at ${x}`);
  near(pixel(29, 600, 200), [0, 0, 0], "above the bar");
  let white = 0;
  for (let y = 0; y < 140; y++)
    for (let x = 0; x < 200; x++) if (pixel(0, x, y).every((value) => value > 200)) white++;
  assert.ok(white > 500, `the label has ${white} white pixels`);
});

test("US-403: a new transition is a folder too, from the list to the finished frames", async (t) => {
  const { applyCommand } = load("@editagent/domain"),
    { components } = await world().run("components.list-components", "project", {
      categories: ["transition"],
    });
  assert.ok(components.some(({ name }) => name === "wipe"));
  // Two pictures of one color, and the transition on the cut between them.
  const [red, blue] = [id(20), id(21)],
    clip = (n, sourceId, timelineStartUs) => ({
      ...{ id: id(n), trackId: id(30), kind: "video", sourceId, timelineStartUs },
      ...{ inPoint: "0", outPoint: "1000000", text: null, componentId: null },
      ...{ opacity: 1, volumeDb: 0, effects: [] },
    }),
    { timeline, run } = world(undefined, {
      ...world().timeline.toSnapshot(),
      sources: [red, blue].map((source) => ({ id: source, kind: "image", durationUs: "1000000" })),
      tracks: [
        {
          ...{ id: id(30), timelineId: TIMELINE, kind: "video", transitions: [] },
          clips: [clip(31, red, "0"), clip(32, blue, "1000000")],
        },
      ],
    });
  const { commands } = await run("editing.add-transition", "timeline", {
      ...{ fromClipId: id(31), toClipId: id(32), name: "wipe", version: "1.0.0" },
      ...{ durationUs: "500000", sound: "dip", props: { line: "#ffffff" } },
    }),
    saved = applyCommand(timeline, commands[0]).timeline.toSnapshot();
  assert.equal(saved.tracks[0].transitions[0].component.name, "wipe");
  const { pixels } = await draw(t, job(saved), { [red]: "0xc01010", [blue]: "0x1010c0" });
  const color = (frame, x) => {
    const [r, g, b] = pixels.subarray(((frame * 360 + 180) * 640 + x) * 3).subarray(0, 3);
    return g > 150 ? "line" : r > b ? "red" : "blue";
  };
  // It has frames 23 to 37, and the cut is in the middle one.
  for (const [frame, x, expected] of [
    ...[22, 23, 29].map((n) => [n, 620, "red"]),
    ...[31, 37, 38].map((n) => [n, 20, "blue"]),
    [22, 320, "red"],
    [30, 320, "line"],
    [38, 320, "blue"],
    [26, 149, "line"],
    [26, 130, "blue"],
    [26, 170, "red"],
  ])
    assert.equal(color(frame, x), expected, `frame ${frame} at ${x}`);
});

test("a title of a job from before the registry still renders with its Windows line break", async (t) => {
  const { timeline } = world(),
    title = (text) => {
      const raw = job(timeline.toSnapshot());
      raw.props.timeline.composition.durationUs = "200000";
      raw.props.timeline.tracks = [
        {
          id: id(13),
          timelineId: TIMELINE,
          kind: "graphics",
          transitions: [],
          clips: [
            {
              ...{ id: id(12), trackId: id(13), kind: "graphics", componentId: id(11) },
              ...{ sourceId: null, text: null, effects: [], opacity: 1, volumeDb: 0 },
              ...{ timelineStartUs: "0", inPoint: "0", outPoint: "200000" },
            },
          ],
        },
      ];
      const props = { text, color: "#ffffff", background: "#16324f", fontSize: 40 };
      raw.props.components = [{ componentId: id(11), type: "title-v1", props }];
      return raw;
    };
  const [windows, unix, joined] = [
    await draw(t, title("سطر أول\r\nسطر ثان")),
    await draw(t, title("سطر أول\nسطر ثان")),
    await draw(t, title("سطر أول سطر ثان")),
  ];
  assert.ok(windows.pixels.equals(unix.pixels), "CRLF has to be one line break");
  assert.ok(!windows.pixels.equals(joined.pixels), "the title has to keep its two lines");
});

test("AC2: invalid props are refused before a render, by the tool and by the render contract", async () => {
  const { applyCommand } = load("@editagent/domain"),
    { parseRenderInput } = load("./dist/infrastructure/contract.js"),
    { timeline, run } = world();
  for (const [change, field] of [
    [{ heightPermille: 900 }, "/heightPermille"],
    [{ color: "red" }, "/color"],
    [{ label: "a".repeat(41) }, "/label"],
    [{ label: undefined }, "/label"],
  ]) {
    const props = JSON.parse(JSON.stringify({ ...PROPS, ...change }));
    await assert.rejects(
      run("editing.add-component", "timeline", placed({ props })),
      ({ code, message }) =>
        code === "invalid_input" && message.includes(`"field":"/props${field}"`),
    );
    // The same props in a saved timeline, however they got there.
    const { commands } = await run("editing.add-component", "timeline", placed()),
      saved = applyCommand(timeline, commands[0]).timeline.toSnapshot();
    saved.componentsV1[0].props = props;
    assert.throws(
      () => parseRenderInput(job(saved)),
      ({ cause }) =>
        cause.stage === "component_resolution" && cause.cause.problems[0].field === field,
    );
  }
  // What the JSON schema of the timeline refuses never gets to the registry.
  for (const [change, field] of [
    [{ heightPermille: null }, "/heightPermille"],
    [{ label: "" }, "/label"],
    [{ label: "a".repeat(1001) }, "/label"],
  ]) {
    const props = { ...PROPS, ...change };
    await assert.rejects(
      run("editing.add-component", "timeline", placed({ props })),
      ({ code, message }) =>
        code === "invalid_input" && message.includes(`"field":"/props${field}"`),
    );
    const { commands } = await run("editing.add-component", "timeline", placed()),
      saved = applyCommand(timeline, commands[0]).timeline.toSnapshot();
    saved.componentsV1[0].props = props;
    assert.throws(
      () => parseRenderInput(job(saved)),
      ({ message, cause }) =>
        message === "Invalid render contract." &&
        cause.problems.length === 1 &&
        cause.problems[0].field === `/props/timeline/componentsV1/0/props${field}`,
    );
  }
});

test("an interval that the tool accepts is one that the render contract accepts", async () => {
  const { applyCommand, AddComponent } = load("@editagent/domain"),
    { parseRenderInput } = load("./dist/infrastructure/contract.js"),
    props = { text: "عنوان Title", color: "#ffffff", background: "#000000", fontSize: 24 };
  const counts = { accepted: 0, refused: 0 };
  for (const [numerator, denominator] of [
    ["30", "1"],
    ["30000", "1001"],
    ["24000", "1001"],
    ["60", "1"],
  ]) {
    const { timeline, run } = world({ numerator, denominator });
    // Around the start and the first frames, and at the end of the composition.
    for (const [startUs, endUs] of [
      ["0", "1"],
      ["1", "2"],
      ["16667", "33333"],
      ["33333", "33334"],
      ["33334", "66667"],
      ["33367", "33368"],
      ["33368", "66733"],
      ["41709", "83416"],
      ["1999999", "2000000"],
      ["1900000", "2000000"],
    ]) {
      const label = `${numerator}/${denominator} ${startUs}-${endUs}`,
        place = { name: "title", version: "1.0.0", props };
      // The same edit without the tool.
      const command = AddComponent(id(10), TIMELINE, {
        component: { id: id(11), ...place },
        clipId: id(12),
        trackId: id(13),
        startUs,
        endUs,
      });
      let renders = true;
      try {
        parseRenderInput(job(applyCommand(timeline, command).timeline.toSnapshot()));
      } catch ({ cause }) {
        assert.equal(cause.stage, "clip_mapping", label);
        renders = false;
      }
      const proposal = run("editing.add-component", "timeline", {
        category: "title",
        ...place,
        startUs,
        endUs,
      });
      if (renders) await proposal;
      else
        await assert.rejects(
          proposal,
          ({ code, message }) =>
            code === "invalid_input" && message.includes('"field":"/endUs","rule":"visible_frame"'),
          label,
        );
      counts[renders ? "accepted" : "refused"]++;
    }
  }
  assert.ok(counts.accepted > 9 && counts.refused > 9, JSON.stringify(counts));
});
