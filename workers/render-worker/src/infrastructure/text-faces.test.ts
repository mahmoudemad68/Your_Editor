import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_CAPTION_STYLE, type FontRolesV1 } from "@editagent/domain";
import { BUNDLED_FONTS, readBundledFont, type BundledFontId } from "@editagent/font-core";
import { PermanentJobError } from "@editagent/job-queue";
import { mapTimeline, projectFontIds, textGroups } from "@editagent/composition";
import type {
  IRenderFonts,
  ResolvedAsset,
  ResolvedFont,
  TextFace,
  TimelineInput,
} from "../application/ports.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { fitWorkspace } from "./asset-staging.js";
import { parseRenderInput } from "./contract.js";
import { startBundleServer } from "./local-bundle-server.js";
import type { RenderObjects } from "./storage.js";
import { RemotionRenderStrategy } from "./strategy.js";
import { planTextFaces } from "./text-faces.js";
import { timelineFixture } from "./timeline-mapping.test.js";
import { MAX_STAGED_BYTES, verifyStaged } from "./verified-assets.js";

const id = (n: number) => `018fe277-6ec0-7000-8000-${String(n).padStart(12, "0")}`;
const FONT = id(700);
const signal = new AbortController().signal;
const bundled = (name: BundledFontId) => BUNDLED_FONTS.find((font) => font.id === name)!;
const nameOf = (font: BundledFontId) => `${bundled(font).sha256}.ttf`;
const ids = (faces: readonly TextFace[]) =>
  faces.map((face) => BUNDLED_FONTS.find((font) => face.name === nameOf(font.id))?.id ?? face.name);
/** Whether a face is used for a character. */
const covers = (face: TextFace, character: string) =>
  face.unicodeRange.split(",").some((range) => {
    const [first, last] = range
      .slice(2)
      .split("-")
      .map((hex) => parseInt(hex, 16));
    const code = character.codePointAt(0)!;
    return code >= first! && code <= (last ?? first!);
  });

/** A render with one caption clip and, if given, one title. */
function render(caption: string | null, roles?: FontRolesV1, title?: string): TimelineInput {
  const input = timelineFixture(),
    { timeline } = input.props,
    clip = timeline.tracks[0]!.clips[0]!;
  const text = (n: number, kind: "caption" | "graphics", value: Partial<typeof clip>) =>
    timeline.tracks.push({
      id: id(n),
      timelineId: timeline.id,
      kind,
      clips: [{ ...clip, id: id(n + 1), trackId: id(n), kind, sourceId: null, ...value }],
      transitions: [],
    });
  if (caption !== null) text(500, "caption", { text: caption });
  if (title !== undefined) {
    text(510, "graphics", { componentId: id(520) });
    input.props.components.push({
      componentId: id(520),
      type: "title-v1",
      props: { text: title, color: "#ffffff", background: "#000000", fontSize: 24 },
    });
  }
  if (roles) timeline.fontRolesV1 = roles;
  return parseRenderInput(input) as TimelineInput;
}
/** Plans like the renderer. `installed` stands in for the font of the executor image. */
async function plan(t: TestContext, input: TimelineInput, installed: BundledFontId = "cairo") {
  const work = await mkdtemp(path.join(tmpdir(), "render-text-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const system = path.join(work, "installed.ttf");
  await writeFile(system, await readBundledFont(bundled(installed)));
  const fonts = [];
  // A validated upload of the project. Its bytes are a real English-only font.
  for (const fontId of projectFontIds(input)) {
    const bytes = await readBundledFont(bundled("montserrat"));
    fonts.push({
      fontId,
      sha256: bundled("montserrat").sha256,
      byteSize: bytes.length,
      name: nameOf("montserrat"),
    });
    await writeFile(path.join(work, nameOf("montserrat")), bytes);
  }
  const faces = await planTextFaces(input, mapTimeline(input), fonts, work, system);
  const files = (await readdir(work)).filter((name) => name !== "installed.ttf").sort();
  return { faces, files };
}

test("the render contract accepts font roles by registry ID only", () => {
  const input = render("Hello", { captions: FONT, titles: "inter" });
  assert.deepEqual(input.props.timeline.fontRolesV1, { captions: FONT, titles: "inter" });
  for (const roles of [
    {},
    { captions: "" },
    { captions: "https://fonts.example/a.ttf" },
    { captions: "../a.ttf" },
    { captions: "Comic Sans" },
    { captions: { id: FONT } },
    { body: "inter" },
  ])
    assert.throws(() => render("Hello", roles as FontRolesV1), PermanentJobError);
});

test("only the fonts of drawn text are staged", () => {
  const other = id(701);
  assert.deepEqual(projectFontIds(render("Hello")), []);
  assert.deepEqual(projectFontIds(render("Hello", { captions: "cairo" })), []);
  assert.deepEqual(projectFontIds(render("Hello", { captions: FONT, titles: other })), [FONT]);
  assert.deepEqual(projectFontIds(render(null, { captions: FONT, titles: other }, "Title")), [
    other,
  ]);
  assert.deepEqual(projectFontIds(render("Hello", { captions: FONT, titles: FONT }, "T")), [FONT]);
  assert.deepEqual(projectFontIds(render("Hello", { keywords: FONT, metadata: other })), []);
});

test("Arabic captions with an English-only font use an Arabic fallback", async (t) => {
  for (const [font, name] of [
    ["inter", "inter"],
    [FONT, "montserrat"],
  ] as const) {
    const { faces } = await plan(t, render("مرحبا بالعالم", { captions: font }));
    // The chosen font only draws the space.
    assert.deepEqual(ids(faces.captions), [name, "noto-sans-arabic"]);
    assert.equal(faces.captions[0]!.unicodeRange, "U+0020");
    assert.ok([..."مرحبابالعالم"].every((c) => covers(faces.captions[1]!, c)));
  }
});

test("mixed text keeps the chosen font for English and one font for all Arabic", async (t) => {
  const { faces, files } = await plan(t, render("Hello مرحبا 2026 😀", { captions: FONT }));
  assert.deepEqual(ids(faces.captions), ["montserrat", "noto-sans-arabic"]);
  const [latin, arabic] = faces.captions;
  for (const c of "Helo2026")
    assert.deepEqual([covers(latin!, c), covers(arabic!, c)], [true, false]);
  for (const c of "مرحبا") assert.deepEqual([covers(latin!, c), covers(arabic!, c)], [false, true]);
  assert.equal(
    faces.captions.some((face) => covers(face, "😀")),
    false,
  );
  assert.deepEqual(files, [nameOf("montserrat"), nameOf("noto-sans-arabic")].sort());
});

test("an Arabic-capable choice draws Arabic itself", async (t) => {
  const { faces } = await plan(t, render("Hello مرحبا", { captions: "cairo" }));
  assert.deepEqual(ids(faces.captions), ["cairo"]);
});

test("captions and titles have separate fonts", async (t) => {
  const input = render("Caption", { captions: "inter", titles: "montserrat" }, "Title");
  assert.deepEqual(textGroups(input, mapTimeline(input)), [
    { target: { role: "captions" }, fonts: ["inter"], texts: ["Caption"] },
    { target: { role: "titles" }, fonts: ["montserrat"], texts: ["Title"] },
  ]);
  const { faces } = await plan(t, input);
  assert.deepEqual([ids(faces.captions), ids(faces.titles)], [["inter"], ["montserrat"]]);
});

test("without a role the installed font stays, and only its gaps get a fallback", async (t) => {
  assert.deepEqual(await plan(t, render("Hello مرحبا", undefined, "عنوان")), {
    faces: { captions: [], titles: [] },
    files: [],
  });
  const { faces } = await plan(t, render("Hello Привет"));
  assert.deepEqual(ids(faces.captions), ["inter"]);
  assert.equal(covers(faces.captions[0]!, "H"), false);
});

test("a supported character that no font draws refuses the render with its own reason", async (t) => {
  // Hebrew is a supported script. The font that stands in for the installed one has none of it.
  await assert.rejects(
    plan(t, render("שלום", { captions: "inter" })),
    (error: unknown) =>
      error instanceof RenderOutputError && error.code === "render_text_glyphs_missing",
  );
});

const asset = (byteSize: number, proxy?: number): ResolvedAsset => ({
  sourceId: id(4),
  kind: "video",
  durationUs: "3000000",
  sha256: "a".repeat(64),
  byteSize,
  name: `${"a".repeat(64)}.mp4`,
  objectKey: "original",
  audioPresent: false,
  ...(proxy
    ? {
        proxy: {
          sha256: "b".repeat(64),
          byteSize: proxy,
          name: `${"b".repeat(64)}.mp4`,
          objectKey: "proxy",
        },
      }
    : {}),
});
const font = (byteSize: number): ResolvedFont => ({
  fontId: FONT,
  sha256: "c".repeat(64),
  byteSize,
  name: `${"c".repeat(64)}.ttf`,
  objectKey: "font",
});
test("fonts and media share one workspace budget", () => {
  const MIB = 1024 * 1024;
  assert.deepEqual(fitWorkspace([asset(400 * MIB, 100 * MIB)], [font(12 * MIB)]), [
    asset(400 * MIB, 100 * MIB),
  ]);
  // A proxy only saves time, so it makes room for a font.
  assert.deepEqual(fitWorkspace([asset(400 * MIB, 100 * MIB)], [font(13 * MIB)]), [
    asset(400 * MIB),
  ]);
  assert.deepEqual(fitWorkspace([asset(MAX_STAGED_BYTES)], []), [asset(MAX_STAGED_BYTES)]);
  assert.throws(() => fitWorkspace([asset(MAX_STAGED_BYTES)], [font(1)]), PermanentJobError);
  assert.throws(() => fitWorkspace([asset(1)], [font(NaN)]), PermanentJobError);
});

test("a render refuses fonts that do not fit, are foreign or cannot be staged, before any download", async () => {
  const { renderVersion } = JSON.parse(
    await readFile(path.join(__dirname, "../bundle/catalog.json"), "utf8"),
  ) as { renderVersion: string };
  const input = { ...render("Hello", { captions: FONT }), renderVersion };
  // Any use of the storage fails the test with a TypeError instead of a PermanentJobError.
  const objects = {} as RenderObjects;
  const asked: unknown[] = [];
  const fonts = (resolve: () => Promise<ResolvedFont[]>): IRenderFonts => ({
    resolve(...request) {
      asked.push(request);
      return resolve();
    },
    stage: () => assert.fail("downloaded"),
  });
  const strategy = (port?: IRenderFonts) =>
    new RemotionRenderStrategy(
      objects,
      1000,
      { resolve: async () => [asset(MAX_STAGED_BYTES)] },
      port,
    ).render(input, input.props.timeline.projectId, id(900), signal, () => undefined);
  await assert.rejects(strategy(), /Font staging unavailable/);
  await assert.rejects(strategy(fonts(async () => [font(1)])), /exceed the workspace limit/);
  await assert.rejects(
    strategy(
      fonts(async () => Promise.reject(new PermanentJobError("Render font is unavailable."))),
    ),
    /font is unavailable/,
  );
  assert.deepEqual(asked, Array(2).fill([input.props.timeline.projectId, [FONT]]));
});

test("the executor checks staged fonts again", async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), "render-verify-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const put = async (text: string, extension: string) => {
    const sha256 = createHash("sha256").update(text).digest("hex");
    await writeFile(path.join(work, `${sha256}.${extension}`), text);
    return { sha256, byteSize: Buffer.byteLength(text), name: `${sha256}.${extension}` };
  };
  const input = render("Hello", { captions: FONT });
  const assets = [
    { sourceId: id(4), kind: "video", durationUs: "3000000", ...(await put("video", "mp4")) },
  ];
  const good = { fontId: FONT, ...(await put("font", "otf")) };
  const verify = (fonts: unknown, value = input) =>
    verifyStaged(value, assets, fonts, work, signal);
  assert.deepEqual(await verify([good]), { assets, fonts: [good] });
  assert.deepEqual((await verify([], render("Hello"))).fonts, []);
  for (const bad of [
    undefined,
    [],
    [good, good],
    [null],
    [{ ...good, fontId: id(701) }],
    [{ ...good, family: "Inter" }],
    [{ ...good, name: "../font.otf" }],
    [{ ...good, name: `${good.sha256}.woff2` }],
    [{ ...good, ...(await put("video", "mp4")) }],
    [{ ...good, byteSize: good.byteSize + 1 }],
    [{ ...good, byteSize: MAX_STAGED_BYTES }],
    [{ ...good, sha256: "d".repeat(64), name: `${"d".repeat(64)}.otf` }],
  ])
    await assert.rejects(verify(bad));
  // A font that the timeline does not ask for is refused as well.
  await assert.rejects(verify([good], render("Hello")), /font set/);
  await writeFile(path.join(work, good.name), "fonT");
  await assert.rejects(verify([good]), /checksum/);
  await rm(path.join(work, good.name));
  await writeFile(path.join(work, "elsewhere"), "font");
  await symlink(path.join(work, "elsewhere"), path.join(work, good.name));
  await assert.rejects(verify([good]));
});

test("word captions are checked in the text that the composition shows", () => {
  const input = timelineFixture();
  input.props.timeline.composition = {
    ...input.props.timeline.composition,
    width: 640,
    height: 360,
  };
  input.props.timeline.captionsV1 = [
    {
      schemaVersion: "1.0.0",
      id: id(20),
      createdBy: id(21),
      assetId: id(4),
      sourceSha256: "b".repeat(64),
      sourceDurationUs: "3000000",
      evidence: { kind: "human-timed", documentSha256: "c".repeat(64), version: "1.0.0" },
      style: { ...DEFAULT_CAPTION_STYLE, fontSize: 14 },
      rules: {
        maxCharacters: 32,
        maxLines: 2,
        maxCharactersPerSecond: 24,
        minDurationUs: "500000",
      },
      blocks: [
        {
          startUs: "0",
          endUs: "900000",
          lines: [
            [
              { text: "مرحبا", startUs: "0", endUs: "300000", confidence: null },
              { text: " world ", startUs: "300000", endUs: "600000", confidence: null },
            ],
            [{ text: "again", startUs: "600000", endUs: "800000", confidence: null }],
          ],
        },
      ],
    },
  ];
  // Both clips of the fixture play the same source range, so the block is drawn twice.
  assert.deepEqual(
    [...new Set(textGroups(input, mapTimeline(input))[0]!.texts)],
    ["مرحبا world\nagain"],
  );
});

test("the bundle server serves only the font files it was given", async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), "render-fonts-http-"));
  await writeFile(path.join(work, "index.html"), "fixture");
  const [ttf, otf, unlisted] = ["a", "b", "c"].map((c) => c.repeat(64));
  await writeFile(path.join(work, `${ttf}.ttf`), "ttf");
  await writeFile(path.join(work, `${otf}.otf`), "otf");
  await writeFile(path.join(work, `${unlisted}.ttf`), "no");
  const bundle = await mkdtemp(path.join(tmpdir(), "render-bundle-"));
  await writeFile(path.join(bundle, "index.html"), "fixture");
  const server = await startBundleServer(bundle, work, [
    { name: `${ttf}.ttf` },
    { name: `${otf}.otf` },
    { name: "index.html" },
  ]);
  t.after(async () => {
    await server.close();
    await rm(work, { recursive: true, force: true });
    await rm(bundle, { recursive: true, force: true });
  });
  for (const [name, type] of [
    [`${ttf}.ttf`, "font/ttf"],
    [`${otf}.otf`, "font/otf"],
  ]) {
    const response = await fetch(`${server.serveUrl}/public/${name}`);
    assert.deepEqual([response.status, response.headers.get("content-type")], [200, type]);
    await response.arrayBuffer();
  }
  for (const name of [`${unlisted}.ttf`, "index.html"])
    assert.equal((await fetch(`${server.serveUrl}/public/${name}`)).status, 404);
});
