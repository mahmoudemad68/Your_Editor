import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BIDI_CONTROL_CHARACTERS,
  FIRST_STRONG_ISOLATE,
  POP_DIRECTIONAL_ISOLATE,
  displayText,
  displayTextOr,
  isolateText,
} from "./display-text";

/** Code points are built at run time so this file contains no literal bidi controls. */
const ch = (...codePoints: number[]) => String.fromCodePoint(...codePoints);
const FSI = ch(0x2068);
const PDI = ch(0x2069);
const RLO = ch(0x202e);

/** The 12 Unicode Bidi_Control code points (PropList.txt). */
const CONTROLS = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
];
const CONTROL_PATTERN = new RegExp(`[${CONTROLS.map((cp) => ch(cp)).join("")}]`, "gu");
const controlsIn = (text: string) => text.match(CONTROL_PATTERN)?.length ?? 0;

const ARABIC_VOCALIZED = `${ch(0x0645, 0x064f, 0x062d, 0x064e, 0x0645, 0x0651, 0x064e, 0x062f)}`;
const TATWEEL = ch(0x0640);
const ZWNJ = ch(0x200c);
const ZWJ = ch(0x200d);
const FAMILY_EMOJI = ch(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);

/** Names that must not change: mixed scripts, digits, punctuation, diacritics and joiners. */
const KEPT = [
  "Launch cut (v2)!",
  "Podcast — حلقة ٣ (v2)! 45%",
  `${ARABIC_VOCALIZED} ${TATWEEL}${TATWEEL} 2026`,
  `ک${ZWNJ}ی and ل${ZWJ}ا`,
  `Team ${FAMILY_EMOJI} edit`,
  "file_name-01.final.mp4",
  "<img src=x onerror=alert(1)>",
];

test("the helper's control set is exactly the 12 Unicode Bidi_Control characters", () => {
  assert.deepEqual(
    BIDI_CONTROL_CHARACTERS.map((char) => char.codePointAt(0)),
    CONTROLS,
  );
  assert.equal(new Set(BIDI_CONTROL_CHARACTERS).size, 12);
});

for (const cp of CONTROLS) {
  const name = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
  test(`${name} is removed alone, inside text, repeated and unbalanced`, () => {
    const c = ch(cp);
    assert.equal(displayText(c), "");
    assert.equal(displayText(`ab${c}cd`), "abcd");
    assert.equal(displayText(`${c}${c}${c}x${c}`), "x");
    assert.equal(displayText(`abc${PDI}${c} escaped? 123`), "abc escaped? 123");
    assert.equal(controlsIn(isolateText(`${c}x${c}`)), 2);
  });
}

test("QA's crafted name loses its own PDI and override", () => {
  const crafted = `abc${PDI}${RLO} escaped? 123`;
  assert.equal(displayText(crafted), "abc escaped? 123");
  assert.equal(isolateText(crafted), `${FSI}abc escaped? 123${PDI}`);
  // Unbalanced and nested input: every delimiter in the output is the application's own pair.
  const nested = `${FSI}${FSI}a${PDI}${PDI}${PDI}${ch(0x2067)}b${ch(0x202b)}c`;
  const isolated = isolateText(nested);
  assert.equal(isolated, `${FSI}abc${PDI}`);
  assert.equal(controlsIn(isolated), 2);
  assert.ok(isolated.startsWith(FIRST_STRONG_ISOLATE));
  assert.ok(isolated.endsWith(POP_DIRECTIONAL_ISOLATE));
});

test("names made only of controls are empty and take the fallback", () => {
  const onlyControls = CONTROLS.map((cp) => ch(cp)).join("");
  assert.equal(displayText(onlyControls), "");
  assert.equal(displayTextOr(onlyControls, "Untitled project"), "Untitled project");
  assert.equal(displayTextOr(` ${RLO} `, "Untitled project"), "Untitled project");
  assert.equal(displayTextOr("Launch", "Untitled project"), "Launch");
  // Zero-width and other default-ignorable characters alone are blank too (QA-UIB4R2-2).
  for (const blank of ["\u200B", "\u2060\u200B", "\uFEFF \u200D", "\u3164", "\u200C\u00AD"])
    assert.equal(displayTextOr(blank, "Untitled project"), "Untitled project");
  // They stay inside visible text, where Arabic joiners carry meaning.
  assert.equal(displayTextOr("عربي\u200Cنص", "Untitled project"), "عربي\u200Cنص");
});

test("mixed Arabic, Latin, digits, punctuation, diacritics, joiners and emoji are kept", () => {
  for (const name of KEPT) assert.equal(displayText(name), name);
  // Joiners survive even next to removed controls.
  assert.equal(displayText(`ل${ch(0x200f)}${ZWJ}ا`), `ل${ZWJ}ا`);
});

test("line and paragraph separators become one space in a single-line label", () => {
  for (const separator of [
    "\n",
    "\r\n",
    ch(0x2028),
    ch(0x2029),
    ch(0x0085),
    ch(0x001c),
    ch(0x000b),
  ]) {
    assert.equal(displayText(`first${separator}second`), "first second");
  }
  assert.equal(displayText(`a\n\n${ch(0x2029)}b`), "a b");
  assert.equal(displayText("tab\tstays"), "tab\tstays");
});

test("cleanup is idempotent and isolation wraps exactly once", () => {
  const samples = [
    ...KEPT,
    `abc${PDI}${RLO} escaped? 123`,
    `${ch(0x200e)}x\r\n${ch(0x2029)}y${ch(0x061c)}`,
    CONTROLS.map((cp) => ch(cp)).join("z"),
  ];
  for (const sample of samples) {
    const once = displayText(sample);
    assert.equal(displayText(once), once);
    assert.equal(controlsIn(once), 0);
    const isolated = isolateText(sample);
    assert.equal(controlsIn(isolated), 2);
    assert.equal(isolateText(once), isolated);
  }
});
