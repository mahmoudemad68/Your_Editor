import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_FONT_IDS, DEFAULT_FONTS } from "@editagent/domain";
import { BUNDLED_FONTS, readBundledFont } from "./bundled.js";
import { readCoverage } from "./coverage.js";
import { MissingGlyphs, planFontFaces, type PlannedFont } from "./font-plan.js";

const bundled = new Map<string, PlannedFont>();
test("the coverage of every default font is read from its bytes", async () => {
  // The domain cannot import this package, so its facts are compared here.
  assert.deepEqual(
    BUNDLED_FONTS.map((font) => font.id),
    [...DEFAULT_FONT_IDS],
  );
  assert.deepEqual(
    BUNDLED_FONTS.map(({ id, metadata: { family, weights, styles, scripts }, tags }) => ({
      id,
      family,
      weights,
      styles,
      scripts,
      tags,
    })),
    DEFAULT_FONTS,
  );
  for (const font of BUNDLED_FONTS) {
    const coverage = await readCoverage(await readBundledFont(font));
    assert.deepEqual(coverage.scripts, font.metadata.scripts);
    assert.equal(coverage.characters.has(0x41), true);
    assert.equal(coverage.characters.has(0x0628), font.metadata.scripts.includes("Arab"));
    bundled.set(font.id, { id: font.id, ...coverage });
  }
});
const chain = (...ids: string[]) => ids.map((id) => bundled.get(id)!);
/** Whether a face draws a character. */
const has = (unicodeRange: string, character: string) =>
  unicodeRange.split(",").some((span) => {
    const [first, last = first] = span
      .slice(2)
      .split("-")
      .map((code) => parseInt(code, 16)) as [number, number?];
    const code = character.codePointAt(0)!;
    return code >= first && code <= last;
  });
const everyFont = ["inter", "montserrat", "noto-sans-arabic", "cairo"];

test("Arabic text with an English-only font comes from the Arabic fallback, and only it", () => {
  const faces = planFontFaces(["مرحبا بكم، ١٢٣"], chain(...everyFont));
  assert.deepEqual(
    faces.map((face) => face.fontId),
    // The space comes from the chosen font.
    ["inter", "noto-sans-arabic"],
  );
  for (const letter of "مرحبابكم،١٢٣") {
    assert.equal(has(faces[0]!.unicodeRange, letter), false);
    assert.equal(has(faces[1]!.unicodeRange, letter), true);
  }
  // A font without joining rules draws the presentation forms.
  assert.equal(has(faces[1]!.unicodeRange, "ﻣ"), true);
});

test("mixed Arabic and English text keeps the chosen font for what it draws", () => {
  const [chosen, arabic, ...rest] = planFontFaces(
    ["Hello مرحبا (2026)"],
    chain("montserrat", "inter", "noto-sans-arabic", "cairo"),
  );
  assert.deepEqual([chosen!.fontId, arabic!.fontId, rest], ["montserrat", "noto-sans-arabic", []]);
  for (const c of "Hello(2026)") assert.equal(has(chosen!.unicodeRange, c), true);
  // A bracket is mirrored in right-to-left text, so its pair is there too.
  const [only] = planFontFaces(["("], chain("montserrat"));
  assert.equal(has(only!.unicodeRange, ")"), true);
});

test("an Arabic font that the project chose draws both scripts alone", () => {
  const faces = planFontFaces(["Hello مرحبا"], chain("cairo", ...everyFont.slice(0, 3)));
  assert.deepEqual(
    faces.map((face) => face.fontId),
    ["cairo"],
  );
});

test("all Arabic comes from one font, because letters of two fonts do not join", () => {
  const partial: PlannedFont = {
    id: "partial",
    scripts: ["Arab"],
    characters: new Set(Array.from("مرحب", (c) => c.codePointAt(0)!)),
  };
  const faces = planFontFaces(["مرحبا"], [partial, ...chain("noto-sans-arabic")]);
  assert.deepEqual(
    faces.map((face) => face.fontId),
    ["noto-sans-arabic"],
  );
});

test("a font with some letters of a script it does not support is not used for them", () => {
  const some: PlannedFont = {
    id: "some",
    scripts: [],
    characters: new Set(Array.from("abc.", (c) => c.codePointAt(0)!)),
  };
  const faces = planFontFaces(["abc."], [some, ...chain("inter")]);
  assert.deepEqual(
    faces.map((face) => [face.fontId, face.unicodeRange]),
    [
      ["some", "U+002E"],
      ["inter", "U+0061-0063"],
    ],
  );
});

test("a cluster stays in one font, in any spelling that the shaper can use", () => {
  const composed: PlannedFont = { id: "composed", scripts: ["Latn"], characters: new Set([0xe9]) };
  assert.deepEqual(planFontFaces(["é"], [composed]), [
    { fontId: "composed", unicodeRange: "U+00E9" },
  ]);
  const base: PlannedFont = { id: "base", scripts: ["Latn"], characters: new Set([0x65]) };
  assert.deepEqual(
    planFontFaces(["é"], [base, composed]).map((face) => face.fontId),
    ["composed"],
  );
});

test("a supported script without a glyph is refused, other text is left to the browser", () => {
  // No default font has Hebrew.
  assert.throws(
    () => planFontFaces(["Hello שלום"], chain(...everyFont)),
    (error: unknown) => error instanceof MissingGlyphs && error.characters.includes("ש"),
  );
  assert.throws(() => planFontFaces(["مرحبا"], chain("inter")), MissingGlyphs);
  assert.deepEqual(planFontFaces(["漢字", "\n", ""], chain("inter")), []);
  // Joiners and direction marks draw nothing.
  assert.equal(planFontFaces(["a‍‏b"], chain("montserrat")).length, 1);
});
