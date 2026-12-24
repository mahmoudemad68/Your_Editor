import {
  FontRejected,
  type FontMetadata,
  type FontScript,
  type FontStyle,
  fontMetadata,
  DomainError,
} from "@editagent/domain";
import { requiredTable, type Sfnt, tableView } from "./sfnt.js";
import type { Work } from "./work.js";

/** Outline tables are checked separately: they depend on the format. */
export const REQUIRED_TABLES = [
  "OS/2",
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "post",
] as const;

/** Reads a font. Every read is bounds-checked: a RangeError is a malformed font. */
export function readMetadata(font: Sfnt, work: Work): FontMetadata {
  try {
    for (const tag of REQUIRED_TABLES) requiredTable(font, tag);
    if (font.format === "ttf") {
      requiredTable(font, "glyf");
      requiredTable(font, "loca");
    } else if (!font.tables.has("CFF ") && !font.tables.has("CFF2"))
      throw new FontRejected("missing_table");
    const names = readNames(font, work);
    const axes = readAxes(font);
    const family = names.get(16) ?? names.get(1);
    if (family === undefined) throw new FontRejected("unusable_metadata");
    return fontMetadata({
      family: family.slice(0, 128).trim(),
      weights: readWeights(font, axes),
      styles: readStyles(font, axes),
      scripts: readScripts(font, work),
      variable: axes.size > 0,
      licenseDescription: names.get(13)?.slice(0, 2000).trim() ?? null,
      licenseUrl: httpUrl(names.get(14)),
    });
  } catch (error) {
    if (error instanceof FontRejected) throw error;
    if (error instanceof RangeError) throw new FontRejected("malformed_font");
    if (error instanceof DomainError) throw new FontRejected("unusable_metadata");
    throw error;
  }
}

/** Large real fonts have some hundreds of records and well under 1 MiB of text. */
const MAX_NAME_RECORDS = 4096;
const MAX_NAME_BYTES = 1024 * 1024;

/** One value per name id: Windows English, then any other Unicode record, then Macintosh. */
function readNames(font: Sfnt, work: Work): Map<number, string> {
  const view = requiredTable(font, "name");
  const count = view.getUint16(2);
  const strings = view.getUint16(4);
  // Records can share text, so a small table can ask for gigabytes. This bounds the decoding
  // here and in HarfBuzz, which copies the text of every record.
  if (count > MAX_NAME_RECORDS) throw new FontRejected("resource_limit_exceeded");
  let total = 0;
  for (let index = 0; index < count; index++) total += view.getUint16(6 + index * 12 + 8);
  if (total > MAX_NAME_BYTES) throw new FontRejected("resource_limit_exceeded");
  work.charge(count + total);
  const best = new Map<number, { rank: number; text: string }>();
  for (let index = 0; index < count; index++) {
    const at = 6 + index * 12;
    const platform = view.getUint16(at);
    const language = view.getUint16(at + 4);
    const id = view.getUint16(at + 6);
    if (![1, 13, 14, 16].includes(id)) continue;
    const rank = platform === 3 ? (language === 0x409 ? 3 : 2) : platform === 0 ? 2 : 1;
    if ((best.get(id)?.rank ?? 0) >= rank) continue;
    const length = Math.min(view.getUint16(at + 8), 8192);
    const start = strings + view.getUint16(at + 10);
    let text = "";
    if (platform === 1)
      for (let i = 0; i < length; i++) {
        // Mac Roman above ASCII is not decoded; no field here depends on it.
        const code = view.getUint8(start + i);
        text += code < 0x80 ? String.fromCharCode(code) : "�";
      }
    else
      for (let i = 0; i + 1 < length; i += 2)
        text += String.fromCharCode(view.getUint16(start + i));
    text = plainText(text);
    if (text !== "") best.set(id, { rank, text });
  }
  return new Map([...best].map(([id, { text }]) => [id, text]));
}

/** Controls, bidi overrides, lone surrogates and other invisible formatting become spaces. */
function plainText(value: string): string {
  return value
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

function httpUrl(value: string | undefined): string | null {
  if (value === undefined || value.length > 500 || !URL.canParse(value)) return null;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && url.href.length <= 500
    ? url.href
    : null;
}

interface Axis {
  readonly min: number;
  readonly max: number;
}

function readAxes(font: Sfnt): Map<string, Axis> {
  const axes = new Map<string, Axis>();
  const view = tableView(font, "fvar");
  if (view === null) return axes;
  const start = view.getUint16(4);
  const count = view.getUint16(8);
  const size = view.getUint16(10);
  if (size < 20 || count > 64) throw new FontRejected("malformed_font");
  for (let index = 0; index < count; index++) {
    const at = start + index * size;
    const tag = String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
    const min = view.getInt32(at + 4) / 65536;
    const initial = view.getInt32(at + 8) / 65536;
    const max = view.getInt32(at + 12) / 65536;
    if (min > initial || initial > max) throw new FontRejected("malformed_font");
    axes.set(tag, { min, max });
  }
  return axes;
}

function readWeights(font: Sfnt, axes: Map<string, Axis>): number[] {
  const axis = axes.get("wght");
  const hundreds = axis
    ? Array.from({ length: 10 }, (_, i) => (i + 1) * 100).filter(
        (weight) => weight >= axis.min && weight <= axis.max,
      )
    : [];
  return hundreds.length > 0 ? hundreds : [requiredTable(font, "OS/2").getUint16(4)];
}

function readStyles(font: Sfnt, axes: Map<string, Axis>): FontStyle[] {
  const selection = requiredTable(font, "OS/2").getUint16(62);
  const own: FontStyle = selection & 0x200 ? "oblique" : selection & 0x1 ? "italic" : "normal";
  const reaches = (tag: string) => {
    const axis = axes.get(tag);
    return axis !== undefined && axis.min !== axis.max;
  };
  const styles = new Set<FontStyle>([own]);
  if (reaches("ital")) styles.add("normal").add("italic");
  if (reaches("slnt")) styles.add("normal").add("oblique");
  return (["normal", "italic", "oblique"] as const).filter((style) => styles.has(style));
}

const range = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, i) => first + i);

/** Every letter here must be drawn before a script counts as supported. */
const SCRIPT_LETTERS: Readonly<Record<FontScript, readonly number[]>> = {
  Latn: [...range(0x41, 0x5a), ...range(0x61, 0x7a)],
  // The 28 letters with hamza forms, teh marbuta and alef maksura. Tatweel is not a letter.
  Arab: [...range(0x0621, 0x063a), ...range(0x0641, 0x064a)],
  Cyrl: [...range(0x0410, 0x044f), 0x0401, 0x0451],
  Grek: [...range(0x0391, 0x03a1), ...range(0x03a3, 0x03a9), ...range(0x03b1, 0x03c9)],
  Hebr: range(0x05d0, 0x05ea),
};
/** Isolated, final, initial and medial forms used when a font has no Arabic GSUB features. */
const ARABIC_FORMS = [...range(0xfe80, 0xfef4)];

function readScripts(font: Sfnt, work: Work): FontScript[] {
  const glyph = readCmap(font, work);
  const draws = (letters: readonly number[]) => {
    const glyphs = letters.map(glyph);
    // A placeholder font maps every letter to one blank or boxed glyph. Unicase fonts map two.
    return glyphs.every((id) => id !== 0) && new Set(glyphs).size * 2 >= letters.length;
  };
  return (Object.keys(SCRIPT_LETTERS) as FontScript[]).filter(
    (script) =>
      draws(SCRIPT_LETTERS[script]) &&
      // Letters that cannot join are not readable Arabic.
      (script !== "Arab" ||
        joinsArabic(font, work) ||
        ARABIC_FORMS.every((form) => glyph(form) !== 0)),
  );
}

/** Whether the script HarfBuzz would select for Arabic text has the joining features. */
function joinsArabic(font: Sfnt, work: Work): boolean {
  const view = tableView(font, "GSUB");
  if (view === null) return false;
  const tagAt = (at: number) => {
    work.charge(8);
    return String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
  };
  const scriptList = view.getUint16(4);
  const featureList = view.getUint16(6);
  const scripts = new Map<string, number>();
  for (let i = 0, count = view.getUint16(scriptList); i < count; i++) {
    const at = scriptList + 2 + i * 6;
    scripts.set(tagAt(at), scriptList + view.getUint16(at + 4));
  }
  const script = ["arab", "DFLT", "dflt", "latn"].map((t) => scripts.get(t)).find((s) => s);
  if (script === undefined) return false;
  const offset = view.getUint16(script);
  if (offset === 0) return false;
  const system = script + offset;
  const features = new Set<string>();
  for (let i = 0, count = view.getUint16(system + 4); i < count; i++)
    features.add(tagAt(featureList + 2 + view.getUint16(system + 6 + i * 2) * 6));
  return ["init", "medi", "fina"].every((tag) => features.has(tag));
}

/** Real fonts have fewer than ten encodings. */
const MAX_ENCODINGS = 64;
/** Two full Unicode ranges. Real fonts map each character once or twice. */
export const MAX_CMAP_WORK = 2 * 0x110000;

/**
 * Segments and groups can overlap, and encodings can share a subtable, so a small table can name
 * billions of characters. HarfBuzz visits each one, and each variation selector even when it maps
 * nothing. Every encoding pays for its visits, including when it shares another's subtable.
 */
function checkCmapSize(view: DataView, work: Work): void {
  const visits = work.part(MAX_CMAP_WORK);
  const encodings = view.getUint16(2);
  if (encodings > MAX_ENCODINGS) throw new FontRejected("resource_limit_exceeded");
  const charge = (count: number) => visits.charge(count);
  const add = (first: number, last: number) => {
    if (last < first) throw new FontRejected("malformed_font");
    charge(last - first + 1);
  };
  for (let index = 0; index < encodings; index++) {
    const at = view.getUint32(4 + index * 8 + 4);
    const format = view.getUint16(at);
    if (format === 0) charge(256);
    else if (format === 6) charge(view.getUint16(at + 8));
    else if (format === 10) charge(view.getUint32(at + 16));
    else if (format === 4) {
      const doubled = view.getUint16(at + 6);
      for (let i = 0; i < doubled; i += 2)
        add(view.getUint16(at + 16 + doubled + i), view.getUint16(at + 14 + i));
    } else if (format === 12 || format === 13) {
      const groups = view.getUint32(at + 12);
      for (let i = 0; i < groups; i++) {
        const group = at + 16 + i * 12;
        add(view.getUint32(group), view.getUint32(group + 4));
      }
    } else if (format === 14) {
      chargeVariationSelectors(view, at, charge);
    }
  }
}

function chargeVariationSelectors(
  cmap: DataView,
  at: number,
  charge: (visits: number) => void,
): void {
  const selectors = cmap.getUint32(at + 6);
  charge(selectors);
  const length = cmap.getUint32(at + 2);
  const recordsEnd = 10 + selectors * 11;
  if (length < recordsEnd || length > cmap.byteLength - at)
    throw new FontRejected("malformed_font");
  const view = new DataView(cmap.buffer, cmap.byteOffset + at, length);

  const mappingCount = (offset: number, recordSize: number) => {
    if (offset === 0) return 0;
    if (offset < recordsEnd || offset + 4 > length) throw new FontRejected("malformed_font");
    const count = view.getUint32(offset);
    if (count > (length - offset - 4) / recordSize) throw new FontRejected("malformed_font");
    return count;
  };
  for (let index = 0; index < selectors; index++) {
    const record = 10 + index * 11;
    const defaults = view.getUint32(record + 3);
    const others = view.getUint32(record + 7);
    const ranges = mappingCount(defaults, 4);
    for (let range = 0; range < ranges; range++)
      charge(1 + view.getUint8(defaults + 4 + range * 4 + 3));
    charge(mappingCount(others, 5));
  }
}

/** Code point to glyph id, zero when the font does not draw it. */
function readCmap(font: Sfnt, work: Work): (code: number) => number {
  const view = requiredTable(font, "cmap");
  checkCmapSize(view, work);
  const glyphs = requiredTable(font, "maxp").getUint16(4);
  let best = { rank: 0, at: 0 };
  for (let i = 0, count = view.getUint16(2); i < count; i++) {
    const at = 4 + i * 8;
    const platform = view.getUint16(at);
    const encoding = view.getUint16(at + 2);
    const offset = view.getUint32(at + 4);
    const format = view.getUint16(offset);
    const unicode =
      (platform === 3 && (encoding === 1 || encoding === 10)) || (platform === 0 && encoding !== 5);
    const rank = !unicode ? 0 : format === 12 ? 2 : format === 4 ? 1 : 0;
    if (rank > best.rank) best = { rank, at: offset };
  }
  // A symbol-only font has no Unicode text to draw.
  if (best.rank === 0) throw new FontRejected("unusable_metadata");
  const { at } = best;
  const lookup = best.rank === 2 ? segments12 : segments4;
  return (code) => {
    const id = lookup(view, at, code, work);
    return id < glyphs ? id : 0;
  };
}

function segments12(view: DataView, at: number, code: number, work: Work): number {
  let low = 0;
  let high = view.getUint32(at + 12) - 1;
  while (low <= high) {
    work.charge(1);
    const middle = (low + high) >>> 1;
    const group = at + 16 + middle * 12;
    const first = view.getUint32(group);
    if (code < first) high = middle - 1;
    else if (code > view.getUint32(group + 4)) low = middle + 1;
    else return view.getUint32(group + 8) + code - first;
  }
  return 0;
}

function segments4(view: DataView, at: number, code: number, work: Work): number {
  const doubled = view.getUint16(at + 6);
  const ends = at + 14;
  const starts = ends + doubled + 2;
  for (let i = 0; i < doubled; i += 2) {
    work.charge(1);
    if (code > view.getUint16(ends + i)) continue;
    const first = view.getUint16(starts + i);
    if (code < first) return 0;
    const delta = view.getUint16(starts + doubled + i);
    const rangeAt = starts + doubled * 2 + i;
    const offset = view.getUint16(rangeAt);
    if (offset === 0) return (code + delta) & 0xffff;
    const id = view.getUint16(rangeAt + offset + (code - first) * 2);
    return id === 0 ? 0 : (id + delta) & 0xffff;
  }
  return 0;
}
