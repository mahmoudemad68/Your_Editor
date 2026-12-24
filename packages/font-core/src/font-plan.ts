/** Chooses a font for every character of a text before anything is drawn (US-407). */
import { FONT_SCRIPTS, type FontScript } from "@editagent/domain";
import type { FontCoverage } from "./coverage.js";

export interface PlannedFont extends FontCoverage {
  readonly id: string;
}
/** One font of a role and the characters that it draws there. */
export interface FontFacePlan {
  readonly fontId: string;
  /** A CSS `unicode-range` value. */
  readonly unicodeRange: string;
}
/** A character of a supported script that no font of the chain draws. */
export class MissingGlyphs extends Error {
  constructor(readonly characters: readonly string[]) {
    super(`No font draws ${characters.map((c) => `U+${hex(c.codePointAt(0)!)}`).join(", ")}.`);
    this.name = "MissingGlyphs";
  }
}

const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });
const scripts = FONT_SCRIPTS.map(
  (script) => [script, new RegExp(`\\p{Script_Extensions=${script}}`, "u")] as const,
);
const arabicLetter = /\p{Script_Extensions=Arab}/u;
/** Shapers draw nothing for these, with or without a glyph. */
const invisible = /[\s\p{Default_Ignorable_Code_Point}\p{Cc}]/u;
const mirrored = /\p{Bidi_Mirrored}/u;
/** Letter forms that a shaper looks up in fonts without joining rules. */
const ARABIC_FORMS = [
  [0xfb50, 0xfdff],
  [0xfe70, 0xfeff],
] satisfies [number, number][];
/** More would only make the message long. */
const MAX_REPORTED = 8;

const hex = (code: number) => code.toString(16).toUpperCase().padStart(4, "0");
const codes = (text: string) => Array.from(text, (c) => c.codePointAt(0)!);
/** The visible characters of a cluster, in every spelling that a shaper tries. */
function spellings(cluster: string): number[][] {
  const visible = Array.from(cluster)
    .filter((c) => !invisible.test(c))
    .join("");
  return [visible, visible.normalize("NFC"), visible.normalize("NFD")].map(codes);
}

/**
 * The fonts of `chain`, best first, that draw `texts`, with the characters each one draws. A
 * grapheme cluster is never split between fonts. A font draws a supported script only when it
 * supports the whole script. All Arabic comes from one font if any single font has all of it,
 * because letters of two fonts do not join.
 *
 * Characters of other scripts that no font draws are left to the browser. A character of a
 * supported script that no font draws throws, so a render cannot show a missing-glyph box for it.
 */
export function planFontFaces(
  texts: Iterable<string>,
  chain: readonly PlannedFont[],
): FontFacePlan[] {
  const clusters = new Set<string>();
  for (const text of texts)
    for (const { segment } of graphemes.segment(text)) clusters.add(segment);
  const ranges = new Map<PlannedFont, Set<number>>();
  const use = (font: PlannedFont, characters: Iterable<number>) => {
    let range = ranges.get(font);
    if (range === undefined) ranges.set(font, (range = new Set()));
    for (const code of characters) if (font.characters.has(code)) range.add(code);
  };
  const missing = new Set<string>();
  const arabic: string[] = [];
  const draws = (font: PlannedFont, cluster: string, needed: readonly FontScript[]) =>
    (needed.length === 0 || needed.some((script) => font.scripts.includes(script))) &&
    spellings(cluster).some((spelling) => spelling.every((code) => font.characters.has(code)));
  const assign = (cluster: string, needed: readonly FontScript[], fonts = chain) => {
    const font = fonts.find((candidate) => draws(candidate, cluster, needed));
    if (font) use(font, [...codes(cluster), ...spellings(cluster).flat()]);
    else if (needed.length > 0)
      for (const c of cluster)
        if (!invisible.test(c) && missing.size < MAX_REPORTED) missing.add(c);
  };
  for (const cluster of clusters) {
    const needed = scripts.filter(([, test]) => test.test(cluster)).map(([script]) => script);
    if (needed.includes("Arab")) arabic.push(cluster);
    else assign(cluster, needed);
  }
  if (arabic.length > 0) {
    const whole = chain.find((font) => arabic.every((cluster) => draws(font, cluster, ["Arab"])));
    for (const cluster of arabic) assign(cluster, ["Arab"], whole ? [whole] : chain);
  }
  if (missing.size > 0) throw new MissingGlyphs([...missing]);
  return chain.flatMap((font) => {
    const range = ranges.get(font);
    if (range === undefined || range.size === 0) return [];
    // A shaper replaces "(" with ")" in right-to-left text, so both have to be reachable.
    if ([...range].some((code) => mirrored.test(String.fromCodePoint(code))))
      use(
        font,
        [...font.characters].filter((code) => mirrored.test(String.fromCodePoint(code))),
      );
    const spans = consecutive([...range].sort((a, b) => a - b));
    if ([...range].some((code) => arabicLetter.test(String.fromCodePoint(code))))
      spans.push(...ARABIC_FORMS);
    return [
      {
        fontId: font.id,
        unicodeRange: spans
          .map(([first, last]) => `U+${hex(first)}${first === last ? "" : `-${hex(last)}`}`)
          .join(","),
      },
    ];
  });
}

function consecutive(sorted: readonly number[]): [number, number][] {
  const spans: [number, number][] = [];
  for (const code of sorted) {
    const last = spans.at(-1);
    if (last && code === last[1] + 1) last[1] = code;
    else spans.push([code, code]);
  }
  return spans;
}
