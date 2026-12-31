/** US-425: the visual comparison, run on the committed reference frames. Needs FFmpeg, not Docker. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import {
  LIMITS,
  compareFrames,
  frameAt,
  probePicture,
  readFrame,
  splitFrames,
  writePng,
} from "../../tools/render/visual-diff.mjs";
import {
  DIRECTORIES,
  compareAll,
  loadCases,
  updateBaselines,
} from "../../tools/render/visual-regression.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { frameTime } = createRequire(root + "workers/render-worker/package.json")(
  "@editagent/domain",
);
const { cases, components } = await loadCases();
let scratch;
before(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "visual-regression-"));
});
after(() => rm(scratch, { recursive: true, force: true }));

const reference = (label, index = 0) => {
  const file = path.join(DIRECTORIES.baselines, `${label}.png`);
  return splitFrames(readFrame(file, probePicture(file)), cases[label].length)[index];
};
/** The frame as the last of twelve that another encoder run made of it. */
function encoded(frame, { crf, preset, threads = 1 }) {
  const file = path.join(scratch, "encoded.mp4");
  execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24"],
      ...["-s", `${frame.width}x${frame.height}`, "-r", "30", "-i", "pipe:0"],
      ...["-vf", "loop=11:1", "-c:v", "libx264", "-preset", preset, "-crf", String(crf)],
      ...["-pix_fmt", "yuv420p", "-threads", String(threads), file],
    ],
    { input: frame.bytes },
  );
  return readFrame(file, frame, 11n);
}
/** A copy with every pixel of one row or column brighter or darker by `contrast` levels. */
function withLine(frame, { row, column, contrast }) {
  const bytes = Buffer.from(frame.bytes);
  for (let y = 0; y < frame.height; y++)
    for (let x = 0; x < frame.width; x++)
      if (y === row || x === column)
        for (let c = 0; c < 3; c++) {
          const at = (y * frame.width + x) * 3 + c;
          bytes[at] += bytes[at] < 128 ? contrast : -contrast;
        }
  return { ...frame, bytes };
}

// Text, a registered title, word captions over a busy picture, a reframed picture and a mix.
const PICTURES = [
  "fixture",
  "caption-unicode",
  "title-safe-text",
  "word-captions",
  "reframe-blurred",
  "mix-ducked",
];
const HARMLESS = [
  { crf: 18, preset: "fast" },
  { crf: 18, preset: "medium", threads: 4 },
  { crf: 23, preset: "veryfast" },
  { crf: 23, preset: "medium", threads: 4 },
];

for (const label of PICTURES) {
  test(`${label}: another encoder run is not a change`, () => {
    const frame = reference(label);
    for (const settings of HARMLESS) {
      const { picture: _picture, ...result } = compareFrames(frame, encoded(frame, settings));
      assert.ok(result.passed, `${JSON.stringify(settings)}: ${JSON.stringify(result)}`);
    }
  });
  test(`${label}: a line of one pixel is a change, also after encoding`, () => {
    const frame = reference(label),
      middle = { row: frame.height >> 1, column: frame.width >> 1 };
    for (const line of [{ row: middle.row }, { column: middle.column }]) {
      const changed = withLine(frame, { ...line, contrast: 96 });
      assert.equal(compareFrames(frame, changed).passed, false, JSON.stringify(line));
      for (const settings of HARMLESS)
        assert.equal(
          compareFrames(frame, encoded(changed, settings)).passed,
          false,
          `${JSON.stringify(line)} ${JSON.stringify(settings)}`,
        );
    }
  });
}

test("a faint change of an area is found, although no single pixel changed much", () => {
  const frame = reference("graphics", 1),
    bytes = Buffer.from(frame.bytes);
  for (let y = 16; y < 32; y++) bytes.fill(20, (y * 64 + 16) * 3, (y * 64 + 32) * 3);
  const result = compareFrames(frame, { ...frame, bytes });
  assert.equal(result.changedPixels, 0);
  assert.ok(result.largestBlock > LIMITS.block);
  assert.equal(result.passed, false);
  assert.deepEqual(
    [...result.picture.bytes.subarray((16 * 64 + 16) * 3, (16 * 64 + 16) * 3 + 3)],
    [255, 170, 0],
  );
});

test("frames of another size never match", () => {
  const frame = reference("graphics");
  const result = compareFrames(frame, {
    ...frame,
    height: 32,
    bytes: frame.bytes.subarray(0, 6144),
  });
  assert.equal(result.passed, false);
  assert.match(result.reason, /64x32 instead of 64x64/);
});

test("a time selects the frame on screen by the rounded clock of the domain", () => {
  for (const [numerator, denominator] of [
    [25n, 1n],
    [30n, 1n],
    [24000n, 1001n],
    [30000n, 1001n],
    [60000n, 1001n],
  ]) {
    const rate = { numerator, denominator };
    for (let frame = 0n; frame < 400n; frame++) {
      const start = frameTime(frame, rate);
      assert.equal(frameAt(start, rate), frame);
      if (frame > 0n) assert.equal(frameAt(start - 1n, rate), frame - 1n);
    }
  }
  assert.throws(() => frameAt("-1", { numerator: 30n, denominator: 1n }));
});

test("every case has a reference that holds one frame for each time, and nothing else is there", async () => {
  const files = (await readdir(DIRECTORIES.baselines)).filter((file) => file.endsWith(".png"));
  assert.deepEqual(
    files.sort(),
    Object.keys(cases)
      .map((label) => `${label}.png`)
      .sort(),
  );
  for (const [label, times] of Object.entries(cases)) {
    const { width } = probePicture(path.join(DIRECTORIES.baselines, `${label}.png`));
    assert.equal(width % times.length, 0, label);
  }
});

test("every component of the compositions has a case", async () => {
  const found = new Set();
  for (const directory of ["workers/render-worker", "packages/composition"])
    for (const file of await readdir(`${root}${directory}/src/composition`))
      for (const [, name] of (
        await readFile(`${root}${directory}/src/composition/${file}`, "utf8")
      ).matchAll(
        /\b(?:const|function|class) (\w+)(?:: React\.FC\b| extends React\.\w*Component\b)/g,
      ))
        found.add(name);
  // Only the in-browser preview uses it, and tools/render/preview-frames.mjs compares that.
  assert.ok(found.delete("MediaSourceProvider"));
  assert.ok(found.has("WordCaption") && found.has("TimelineComposition"));
  // The types that a stored timeline can name, which the render contract and the catalog list.
  const contract = await readFile(root + "packages/schemas/src/render-job.schema.json", "utf8");
  for (const [, type] of contract.matchAll(/"const": "([a-z-]+-v\d+)"/g)) found.add(type);
  const catalog = await readFile(
    root + "workers/render-worker/src/infrastructure/build-bundle.ts",
    "utf8",
  );
  for (const [, type] of catalog.matchAll(/type: "([a-z-]+-v\d+)"/g)) found.add(type);
  // The component packages (US-401).
  for (const folder of await readdir(`${root}packages/components/src/plugins`)) found.add(folder);
  assert.ok(["solid-v1", "title-v1", "word-captions-v1"].every((type) => found.has(type)));
  assert.deepEqual(Object.keys(components).sort(), [...found].sort());
  for (const [name, labels] of Object.entries(components)) {
    assert.ok(labels.length > 0, name);
    for (const label of labels) assert.ok(label in cases, `${name}: ${label}`);
  }
});

/** A small copy of the real layout: two cases, their renders and the reports of the proof. */
async function project(name, { rendered = ["fixture", "graphics"], line = false } = {}) {
  const base = path.join(scratch, name),
    directories = {
      baselines: path.join(base, "baselines"),
      renders: path.join(base, "renders"),
      output: path.join(base, "output"),
    };
  for (const directory of [directories.baselines, directories.renders])
    await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directories.baselines, "cases.json"),
    JSON.stringify({ components: {}, cases: { fixture: ["0"], graphics: ["33333"] } }),
  );
  for (const label of ["fixture", "graphics"]) {
    const frame = reference(label);
    writePng(path.join(directories.baselines, `${label}.png`), frame);
    const changed =
      line && label === "graphics" ? withLine(frame, { row: 9, contrast: 200 }) : frame;
    encoded(changed, { crf: 18, preset: "fast" });
    await copyFile(
      path.join(scratch, "encoded.mp4"),
      path.join(directories.renders, `${label}.mp4`),
    );
  }
  const artifacts = (labels) => labels.map((label) => ({ label, key: `renders/v/p/${label}.mp4` }));
  await writeFile(
    path.join(directories.renders, "report.json"),
    JSON.stringify({
      timeline: { artifacts: artifacts(rendered.filter((label) => label !== "fixture")) },
      profiles: { artifacts: [] },
    }),
  );
  await writeFile(
    path.join(directories.renders, "editing-report.json"),
    // Output of an edit tool, which is no render of a timeline and needs no case.
    JSON.stringify({ artifacts: [{ label: "tool-crop-video", key: "projects/p/derived/x.mp4" }] }),
  );
  await writeFile(
    path.join(directories.renders, "audio-report.json"),
    JSON.stringify({ artifacts: [] }),
  );
  return directories;
}
/** What GitHub Actions sets in the run that compares. */
const CI_RUN = {
  GITHUB_ACTIONS: "true",
  GITHUB_RUN_ID: "51786434786",
  GITHUB_SHA: "f488d51d4b591982011c729a724ae046f43fa8d7",
};
const files = async (directory) => (await readdir(directory, { recursive: true })).sort();
const contents = async (directory) =>
  Object.fromEntries(
    await Promise.all(
      (await readdir(directory)).map(async (file) => [
        file,
        (await readFile(path.join(directory, file))).toString("base64"),
      ]),
    ),
  );

test("a passing comparison writes a report and no picture", async () => {
  const directories = await project("same");
  const report = await compareAll(directories);
  assert.deepEqual(report.failures, []);
  assert.equal(report.passed, true);
  assert.deepEqual(await files(directories.output), ["report.json"]);
});

test("a failing comparison writes the three pictures and leaves the references alone", async () => {
  const directories = await project("changed", { line: true }),
    before = await contents(directories.baselines);
  const report = await compareAll(directories);
  assert.equal(report.passed, false);
  assert.deepEqual(
    report.failures.map(({ label }) => label),
    ["graphics"],
  );
  assert.deepEqual(await files(directories.output), [
    "graphics",
    "graphics/actual.png",
    "graphics/difference.png",
    "graphics/expected.png",
    "report.json",
  ]);
  const difference = path.join(directories.output, "graphics/difference.png");
  const { bytes } = readFrame(difference, probePicture(difference));
  assert.deepEqual([...bytes.subarray((9 * 64 + 30) * 3, (9 * 64 + 30) * 3 + 3)], [255, 0, 0]);
  assert.deepEqual(await contents(directories.baselines), before);
});

test("missing and unknown renders, references and proofs fail instead of being skipped", async () => {
  const directories = await project("gaps", { rendered: ["fixture", "new-fixture"] });
  await rm(path.join(directories.baselines, "fixture.png"));
  await copyFile(
    path.join(directories.baselines, "graphics.png"),
    path.join(directories.baselines, "forgotten.png"),
  );
  const { passed, failures } = await compareAll(directories);
  assert.equal(passed, false);
  assert.deepEqual(Object.fromEntries(failures.map(({ label, reason }) => [label, reason])), {
    "new-fixture": "render has no case in cases.json",
    forgotten: "reference has no case in cases.json",
    fixture: "there is no reference frame yet",
    graphics: "the proof did not render this case",
  });
  // The picture that a new reference is made of is in the artifact.
  assert.ok((await files(directories.output)).includes("fixture/actual.png"));
  await rm(path.join(directories.renders, "report.json"));
  await assert.rejects(compareAll(directories), /No complete render proof/);
});

test("CI cannot change a reference", async () => {
  const directories = await project("ci", { line: true }),
    before = await contents(directories.baselines);
  await compareAll({ ...directories, env: CI_RUN });
  for (const env of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }])
    await assert.rejects(
      updateBaselines({ ...directories, from: directories.output, env }),
      /never in CI/,
    );
  assert.deepEqual(await contents(directories.baselines), before);
  const workflow = await readFile(root + ".github/workflows/ci.yml", "utf8");
  assert.ok(workflow.includes("run: pnpm render:visual\n"));
  assert.ok(!/render:visual:update|visual-regression\.mjs/.test(workflow));
});

test("local renders never become references", async () => {
  const directories = await project("local", { line: true }),
    before = await contents(directories.baselines),
    from = directories.output;
  await assert.rejects(updateBaselines({ ...directories, env: {} }), /--from/);
  await assert.rejects(
    updateBaselines({ ...directories, from: directories.renders, env: {} }),
    /does not come from a CI run/,
  );
  // A local comparison leaves the same files as the artifact, but no CI run.
  assert.equal((await compareAll({ ...directories, env: {} })).run, null);
  for (const labels of [[], ["graphics"]])
    await assert.rejects(
      updateBaselines({ ...directories, from, labels, env: {} }),
      /does not come from a CI run/,
    );
  await rm(path.join(from, "report.json"));
  await assert.rejects(updateBaselines({ ...directories, from, env: {} }), /no readable report/);
  assert.deepEqual(await contents(directories.baselines), before);
});

test("an update copies only what changed from the CI artifact, byte for byte", async () => {
  const directories = await project("update", { line: true }),
    from = directories.output,
    before = await contents(directories.baselines);
  await compareAll({ ...directories, env: CI_RUN });
  await copyFile(
    path.join(directories.baselines, "graphics.png"),
    path.join(directories.baselines, "forgotten.png"),
  );
  const actual = await readFile(path.join(from, "graphics/actual.png"));
  assert.deepEqual(await updateBaselines({ ...directories, from, env: {} }), {
    run: { id: CI_RUN.GITHUB_RUN_ID, commit: CI_RUN.GITHUB_SHA },
    adopted: [{ label: "graphics", sha256: createHash("sha256").update(actual).digest("hex") }],
    removed: ["forgotten"],
  });
  const updated = await contents(directories.baselines);
  assert.equal(updated["fixture.png"], before["fixture.png"]);
  assert.equal(updated["graphics.png"], actual.toString("base64"));
  assert.notEqual(updated["graphics.png"], before["graphics.png"]);
  assert.equal("forgotten.png" in updated, false);
  // Adopting the same artifact again changes nothing.
  assert.deepEqual((await updateBaselines({ ...directories, from, env: {} })).adopted, []);
  for (const [label, reason] of [
    ["../secret", /no case in cases\.json/],
    ["fixture", /no actual\.png/],
  ])
    await assert.rejects(
      updateBaselines({ ...directories, from, labels: [label], env: {} }),
      reason,
    );
  assert.equal((await compareAll(directories)).passed, true);
});
