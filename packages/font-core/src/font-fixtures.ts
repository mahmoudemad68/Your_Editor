/** Fonts built from the bundled assets, for the tests and `tools/benchmarks/fonts`. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { BUNDLED_FONTS } from "./bundled.js";
import { checksum, dataView, parseSfnt } from "./sfnt.js";

export const bundled = (id: string) => BUNDLED_FONTS.find((font) => font.id === id)!;
export const asset = (id: string) =>
  new Uint8Array(readFileSync(path.join(__dirname, "../assets", bundled(id).file)));
/** The pinned release of Cairo, a variable font. Its exact bytes are trusted. */
export const variableCairo = asset("cairo");
export const inter = asset("inter");

export type Tables = Map<string, Uint8Array>;
export function tablesOf(bytes: Uint8Array): Tables {
  return new Map(
    [...parseSfnt(bytes).tables.values()].map(({ tag, offset, length }) => [
      tag,
      bytes.slice(offset, offset + length),
    ]),
  );
}

/** Writes a font with correct offsets and checksums, so only the edited content is wrong. */
export function build(tables: Tables, version = 0x00010000): Uint8Array {
  const entries = [...tables].sort(([a], [b]) => (a < b ? -1 : 1));
  let offset = 12 + entries.length * 16;
  const out = new Uint8Array(
    entries.reduce((sum, [, data]) => sum + Math.ceil(data.length / 4) * 4, offset),
  );
  const view = dataView(out);
  view.setUint32(0, version);
  view.setUint16(4, entries.length);
  entries.forEach(([tag, data], index) => {
    const record = 12 + index * 16;
    out.set(data, offset);
    out.set(Buffer.from(tag, "latin1"), record);
    view.setUint32(record + 8, offset);
    view.setUint32(record + 12, data.length);
    view.setUint32(record + 4, checksum(view, { tag, offset, length: data.length }));
    offset += Math.ceil(data.length / 4) * 4;
  });
  return out;
}

export function edited(bytes: Uint8Array, change: (tables: Tables) => void): Uint8Array {
  const tables = tablesOf(bytes);
  change(tables);
  return build(tables);
}

export const VARIATION_TABLES = ["HVAR", "MVAR", "avar", "fvar", "gvar"];
/** Cairo at its default weight without variation data, as an upload must be. */
export const cairo = edited(variableCairo, (tables) => {
  for (const tag of [...VARIATION_TABLES, "STAT"]) tables.delete(tag);
  // Kerning deltas are in GDEF, and GSUB swaps some glyphs by weight.
  dataView(tables.get("GDEF")!).setUint32(14, 0);
  dataView(tables.get("GSUB")!).setUint32(10, 0);
});

export const u16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];
export const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];

/** One Unicode format 12 subtable with the given one-character mappings. */
export function cmap(mappings: readonly (readonly [number, number])[]): Uint8Array {
  const out = new Uint8Array(12 + 16 + mappings.length * 12);
  const view = dataView(out);
  view.setUint16(2, 1);
  view.setUint16(4, 3);
  view.setUint16(6, 10);
  view.setUint32(8, 12);
  view.setUint16(12, 12);
  view.setUint32(16, 16 + mappings.length * 12);
  view.setUint32(24, mappings.length);
  [...mappings]
    .sort(([a], [b]) => a - b)
    .forEach(([code, glyph], index) => {
      view.setUint32(28 + index * 12, code);
      view.setUint32(32 + index * 12, code);
      view.setUint32(36 + index * 12, glyph);
    });
  return out;
}
export const span = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);
export const LATIN = [...span(0x41, 0x5a), ...span(0x61, 0x7a)];
export const ARABIC = [...span(0x621, 0x63a), ...span(0x641, 0x64a)];

/** A CFF number that is always five bytes, so offsets do not move the data they point to. */
const integer = (value: number) => [29, ...u32(value)];
const index = (items: readonly (readonly number[])[], wide = false) => {
  const count = wide ? u32(items.length) : u16(items.length);
  if (items.length === 0) return count;
  let offset = 1;
  const offsets = [offset, ...items.map((item) => (offset += item.length))];
  return [...count, 4, ...offsets.flatMap(u32), ...items.flat()];
};
export const variableTables = tablesOf(variableCairo);
export const cairoGlyphs = dataView(tablesOf(cairo).get("maxp")!).getUint16(4);

export interface Charstrings {
  /** Glyph 1. Every other glyph is empty, unless `repeated`. */
  readonly glyph?: readonly number[];
  readonly repeated?: boolean;
  readonly local?: readonly (readonly number[])[];
  readonly global?: readonly (readonly number[])[];
}

function withOutlines(tag: "CFF " | "CFF2", bytes: readonly number[] | Uint8Array) {
  const tables = tablesOf(cairo);
  for (const old of ["glyf", "loca", "gasp", "prep"]) tables.delete(old);
  tables.set("maxp", new Uint8Array([0, 0, 0x50, 0, ...u16(cairoGlyphs)]));
  tables.set(tag, new Uint8Array(bytes));
  return build(tables, 0x4f54544f);
}

const glyphPrograms = (glyph: readonly number[], empty: readonly number[]) =>
  Array.from({ length: cairoGlyphs }, (_, id) => (id === 1 ? glyph : empty));

/** Cairo's tables with its outlines replaced by a CFF table. */
export function openTypeCff({
  glyph = [14],
  repeated = false,
  local = [],
  global = [],
}: Charstrings = {}): Uint8Array {
  const strings = index(glyphPrograms(glyph, repeated ? glyph : [14]));
  // Operators: charset (15), CharStrings (17), Private (18), and Subrs (19) in Private.
  const dict = (charset: number, start: number, size: number) => [
    ...[...integer(charset), 15],
    ...[...integer(start), 17],
    ...[...integer(size), ...integer(start + strings.length), 18],
  ];
  const before = (charset: number, start: number, size: number) => [
    ...[1, 0, 4, 4],
    ...index([[0x41]]),
    ...index([dict(charset, start, size)]),
    ...index([]),
    ...index(global),
  ];
  const charset = before(0, 0, 0).length;
  const privateDict = local.length === 0 ? [] : [...integer(6), 19];
  return withOutlines("CFF ", [
    ...before(charset, charset + 5, privateDict.length),
    ...[2, ...u16(1), ...u16(cairoGlyphs - 2)],
    ...strings,
    ...privateDict,
    ...(local.length === 0 ? [] : index(local)),
  ]);
}

/**
 * A CID-keyed OTF with `fonts` font dictionaries that all name one Private dictionary of `size`
 * bytes. That dictionary is valid: it repeats an operator without operands.
 */
export function sharedPrivate(fonts: number, size: number): Uint8Array {
  const strings = index(glyphPrograms([14], [14]));
  const charset = [2, ...u16(1), ...u16(cairoGlyphs - 2)];
  // Format 3 with one range: every glyph uses font 0.
  const select = [3, ...u16(1), ...u16(0), 0, ...u16(cairoGlyphs)];
  const array = (at: number) =>
    index(Array.from({ length: fonts }, () => [...integer(size), ...integer(at), 18]));
  // Operators: ROS (12 30), charset (15), CharStrings (17), FDArray (12 36), FDSelect (12 37).
  const before = (start: number) => {
    const stringsAt = start + charset.length;
    const selectAt = stringsAt + strings.length;
    const top = [
      ...[...integer(391), ...integer(392), ...integer(0), 12, 30],
      ...[...integer(start), 15, ...integer(stringsAt), 17],
      ...[...integer(selectAt + select.length), 12, 36, ...integer(selectAt), 12, 37],
    ];
    const names = ["Adobe", "Identity"].map((name) => [...Buffer.from(name)]);
    return [1, 0, 4, 4, ...index([[0x41]]), ...index([top]), ...index(names), ...index([])];
  };
  const head = [...before(before(0).length), ...charset, ...strings, ...select];
  const bytes = new Uint8Array(head.length + array(0).length + size);
  bytes.set([...head, ...array(head.length + array(0).length)]);
  return withOutlines("CFF ", bytes);
}
/** The dictionaries of `sharedPrivate` other than the shared one, in bytes. */
export const sharedPrivateOverhead = (fonts: number) => 43 + fonts * 11;

/** The same with a CFF2 table, and with a variation store of one region when it is variable. */
export function openTypeCff2(
  { glyph = [], local = [], global = [] }: Charstrings = {},
  { variable = false, dictionary = [] as readonly number[] } = {},
): Uint8Array {
  const strings = index(glyphPrograms(glyph, []), true);
  const privateDict = [...dictionary, ...(local.length === 0 ? [] : [...integer(6), 19])];
  const region = [...u16(0), ...u16(0x4000), ...u16(0x4000)];
  const regions = [...u16(1), ...u16(1), ...region];
  const variations = [
    ...[...u16(1), ...u32(12), ...u16(1), ...u32(12 + regions.length)],
    ...regions,
    ...[...u16(0), ...u16(0), ...u16(1), ...u16(0)],
  ];
  const store = variable ? [...u16(variations.length), ...variations] : [];
  // Operators: CharStrings (17), FDArray (12 36), VariationStore (24).
  const top = (at: number, fonts: number, variation: number) => [
    ...[...integer(at), 17],
    ...[...integer(fonts), 12, 36],
    ...(variable ? [...integer(variation), 24] : []),
  ];
  const fontDict = (at: number) =>
    index([[...integer(privateDict.length), ...integer(at), 18]], true);
  const size = top(0, 0, 0).length;
  const start = 5 + size + index(global, true).length;
  const fonts = start + strings.length;
  const variation = fonts + fontDict(0).length;
  return withOutlines("CFF2", [
    ...[2, 0, 5, ...u16(size)],
    ...top(start, fonts, variation),
    ...index(global, true),
    ...strings,
    ...fontDict(variation + store.length),
    ...store,
    ...privateDict,
    ...(local.length === 0 ? [] : index(local, true)),
  ]);
}

/** Operands for small numbers. */
export const n = (...values: number[]) => values.map((value) => value + 139);
export const [
  RLINETO,
  CALLSUBR,
  RETURN,
  ENDCHAR,
  BLEND,
  HINTMASK,
  RMOVETO,
  HSTEM,
  CALLGSUBR,
  VSINDEX,
] = [5, 10, 11, 14, 16, 19, 21, 1, 29, 15];

/** Static Cairo with `encodings` more encodings that share one format 14 subtable. */
export function withSelectors(
  selectors: number,
  encodings: number,
  emptyLists = false,
): Uint8Array {
  const latin = cmap(LATIN.map((code) => [code, 3])).slice(12);
  const header = 4 + (encodings + 1) * 8;
  const out = new Uint8Array(header + latin.length + 10 + selectors * 11 + 4);
  const view = dataView(out);
  const shared = header + latin.length;
  view.setUint16(2, encodings + 1);
  for (let id = 0; id <= encodings; id++) {
    // Platform 1 sorts before the Unicode encoding.
    view.setUint16(4 + id * 8, id < encodings ? 1 : 3);
    view.setUint16(6 + id * 8, id < encodings ? id : 10);
    view.setUint32(8 + id * 8, id < encodings ? shared : header);
  }
  out.set(latin, header);
  view.setUint16(shared, 14);
  view.setUint32(shared + 2, out.length - shared);
  view.setUint32(shared + 6, selectors);
  // Each selector has no mappings: absent, or one empty list that they share.
  for (let id = 0; id < selectors; id++) {
    view.setUint32(shared + 13 + id * 11, emptyLists ? 10 + selectors * 11 : 0);
    view.setUint32(shared + 17 + id * 11, emptyLists ? 10 + selectors * 11 : 0);
  }
  return edited(cairo, (t) => t.set("cmap", out));
}

/**
 * Static Cairo with a GSUB table whose `lookups` lookups are all the same contextual rule. The rule
 * has `positions` positions that share one list of every glyph, and applies two of the lookups
 * again. Zero bytes at the end raise the limit that HarfBuzz sets by the length of the table.
 */
export function sharedCoverage(lookups: number, positions: number): Uint8Array {
  const scripts = [...u16(1), ...Buffer.from("DFLT"), ...u16(8), ...u16(4), ...u16(0)];
  const system = [...u16(0), ...u16(0xffff), ...u16(1), ...u16(0)];
  const all = Array.from({ length: lookups }, (_, id) => u16(id)).flat();
  const features = [
    ...u16(1),
    ...Buffer.from("liga"),
    ...u16(8),
    ...u16(0),
    ...u16(lookups),
    ...all,
  ];
  const scriptsAt = 10;
  const featuresAt = scriptsAt + scripts.length + system.length;
  const lookupsAt = featuresAt + features.length;
  const coverageAt = 6 + positions * 2 + 8;
  const rule = [
    ...[...u16(3), ...u16(positions), ...u16(2)],
    ...Array<number[]>(positions).fill(u16(coverageAt)).flat(),
    ...[...u16(0), ...u16(0), ...u16(0), ...u16(1)],
    ...[...u16(2), ...u16(1), ...u16(0), ...u16(cairoGlyphs - 1), ...u16(0)],
  ];
  const table = [
    ...[...u16(1), ...u16(0), ...u16(scriptsAt), ...u16(featuresAt), ...u16(lookupsAt)],
    ...[...scripts, ...system, ...features],
    ...[
      ...u16(lookups),
      ...Array<number[]>(lookups)
        .fill(u16(2 + lookups * 2))
        .flat(),
    ],
    ...[...u16(5), ...u16(0), ...u16(1), ...u16(8), ...rule],
  ];
  const bytes = new Uint8Array(table.length + 1_000_000);
  bytes.set(table);
  return edited(cairo, (t) => t.set("GSUB", bytes));
}

/** An OTF whose first subroutine calls the next one `calls` times, and so on. */
export const nestedCalls = (levels: number, calls: number, repeated = false) =>
  openTypeCff({
    repeated,
    glyph: [...n(-107), CALLSUBR!, ENDCHAR!],
    local: Array.from({ length: levels }, (_, level) =>
      level === levels - 1
        ? [RETURN!]
        : [
            ...Array<number[]>(calls)
              .fill([...n(level + 1 - 107), CALLSUBR!])
              .flat(),
            RETURN!,
          ],
    ),
  });
