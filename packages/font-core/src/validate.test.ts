import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { brotliCompressSync, constants } from "node:zlib";
import {
  FontRejected,
  type FontRejectionCode,
  type FontUploadFormat,
  MAX_FONT_BYTES,
  MAX_FONT_UPLOAD_BYTES,
  supportsArabic,
} from "@editagent/domain";
import compress from "wawoff2/compress.js";
import { BUNDLED_FONTS, readBundledFont } from "./bundled.js";
import { KEPT_TABLES } from "./reserialize.js";
import { checksum, dataView, parseSfnt } from "./sfnt.js";
import { validateFont } from "./validate.js";
import { FontValidator, FontValidatorBusy, FontValidatorTimeout } from "./validator.js";
import { checkWoff2 } from "./woff2.js";

const bundled = (id: string) => BUNDLED_FONTS.find((font) => font.id === id)!;
const asset = (id: string) =>
  new Uint8Array(readFileSync(path.join(__dirname, "../assets", bundled(id).file)));
const cairo = asset("cairo");
const inter = asset("inter");

type Tables = Map<string, Uint8Array>;
function tablesOf(bytes: Uint8Array): Tables {
  return new Map(
    [...parseSfnt(bytes).tables.values()].map(({ tag, offset, length }) => [
      tag,
      bytes.slice(offset, offset + length),
    ]),
  );
}

/** Writes a font with correct offsets and checksums, so only the edited content is wrong. */
function build(tables: Tables, version = 0x00010000): Uint8Array {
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

function edited(bytes: Uint8Array, change: (tables: Tables) => void): Uint8Array {
  const tables = tablesOf(bytes);
  change(tables);
  return build(tables);
}

/** One Unicode format 12 subtable with the given one-character mappings. */
function cmap(mappings: readonly (readonly [number, number])[]): Uint8Array {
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
const span = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);
const LATIN = [...span(0x41, 0x5a), ...span(0x61, 0x7a)];
const ARABIC = [...span(0x621, 0x63a), ...span(0x641, 0x64a)];

const woff2 = async (bytes: Uint8Array) => (await compress(bytes)).slice();

async function rejects(
  bytes: Uint8Array,
  code: FontRejectionCode,
  format: FontUploadFormat = "ttf",
): Promise<void> {
  await assert.rejects(validateFont(bytes, format), (error) => {
    assert.ok(error instanceof FontRejected, String(error));
    assert.equal(error.code, code);
    return true;
  });
}

test("Cairo is detected as Arabic with weights 400 to 900", async () => {
  const { metadata, format } = await validateFont(cairo, "ttf");
  assert.equal(metadata.family, "Cairo");
  assert.equal(supportsArabic(metadata), true);
  for (const weight of [400, 500, 600, 700, 800, 900]) assert.ok(metadata.weights.includes(weight));
  assert.equal(metadata.variable, true);
  assert.match(metadata.licenseDescription ?? "", /SIL Open Font License/);
  assert.equal(format, "ttf");
});

test("every bundled font matches its pinned bytes, its manifest metadata and ships a license", async () => {
  assert.deepEqual(
    BUNDLED_FONTS.map((font) => font.metadata.family),
    ["Cairo", "Inter", "Montserrat", "Noto Sans Arabic"],
  );
  for (const font of BUNDLED_FONTS) {
    const bytes = await readBundledFont(font);
    assert.equal(bytes.byteLength, font.byteSize);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), font.sha256);
    assert.deepEqual((await validateFont(bytes, font.format)).metadata, font.metadata);
    const license = readFileSync(
      path.join(__dirname, "../assets", path.dirname(font.file), "OFL.txt"),
      "utf8",
    );
    assert.match(license, /SIL OPEN FONT LICENSE Version 1\.1/);
  }
  assert.deepEqual(
    BUNDLED_FONTS.filter((font) => font.arabicFallback).map((font) => font.id),
    ["noto-sans-arabic"],
  );
  assert.equal(supportsArabic(bundled("inter").metadata), false);
  assert.equal(supportsArabic(bundled("montserrat").metadata), false);
});

test("WOFF2 is stored as the same TrueType font", async () => {
  const direct = await validateFont(cairo, "ttf");
  const decoded = await validateFont(await woff2(cairo), "woff2");
  assert.equal(decoded.format, "ttf");
  assert.deepEqual(decoded.metadata, direct.metadata);
});

const u16 = (value: number) => [(value >> 8) & 0xff, value & 0xff];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];
/** A CFF number that is always five bytes, so offsets do not move the data they point to. */
const integer = (value: number) => [29, ...u32(value)];
const index = (items: readonly (readonly number[])[], wide = false) => {
  const count = wide ? u32(items.length) : u16(items.length);
  if (items.length === 0) return count;
  let offset = 1;
  const offsets = [offset, ...items.map((item) => (offset += item.length))];
  return [...count, 4, ...offsets.flatMap(u32), ...items.flat()];
};
const cairoGlyphs = dataView(tablesOf(cairo).get("maxp")!).getUint16(4);

interface Charstrings {
  /** Glyph 1. Every other glyph is empty. */
  readonly glyph?: readonly number[];
  readonly local?: readonly (readonly number[])[];
  readonly global?: readonly (readonly number[])[];
}

function withOutlines(tag: "CFF " | "CFF2", bytes: readonly number[], drop: readonly string[]) {
  const tables = tablesOf(cairo);
  for (const old of ["glyf", "loca", "gvar", "gasp", "prep", ...drop]) tables.delete(old);
  tables.set("maxp", new Uint8Array([0, 0, 0x50, 0, ...u16(cairoGlyphs)]));
  tables.set(tag, new Uint8Array(bytes));
  return build(tables, 0x4f54544f);
}

const glyphPrograms = (glyph: readonly number[], empty: readonly number[]) =>
  Array.from({ length: cairoGlyphs }, (_, id) => (id === 1 ? glyph : empty));

/** Cairo's tables with its outlines replaced by a static CFF table. */
function openTypeCff({ glyph = [14], local = [], global = [] }: Charstrings = {}): Uint8Array {
  const strings = index(glyphPrograms(glyph, [14]));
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
  return withOutlines(
    "CFF ",
    [
      ...before(charset, charset + 5, privateDict.length),
      ...[2, ...u16(1), ...u16(cairoGlyphs - 2)],
      ...strings,
      ...privateDict,
      ...(local.length === 0 ? [] : index(local)),
    ],
    ["fvar", "avar", "HVAR", "MVAR", "STAT"],
  );
}

/** The same with a variable CFF2 table: one block of two regions on Cairo's two axes. */
function openTypeCff2({ glyph = [], local = [], global = [] }: Charstrings = {}): Uint8Array {
  const strings = index(glyphPrograms(glyph, []), true);
  const privateDict = local.length === 0 ? [] : [...integer(6), 19];
  const region = [...u16(0), ...u16(0x4000), ...u16(0x4000)];
  const regions = [...u16(2), ...u16(2), ...region, ...region, ...region, ...region];
  const store = [
    ...[...u16(1), ...u32(12), ...u16(1), ...u32(12 + regions.length)],
    ...regions,
    ...[...u16(0), ...u16(0), ...u16(2), ...u16(0), ...u16(1)],
  ];
  // Operators: CharStrings (17), FDArray (12 36), VariationStore (24).
  const top = (at: number, fonts: number, variation: number) => [
    ...[...integer(at), 17],
    ...[...integer(fonts), 12, 36],
    ...[...integer(variation), 24],
  ];
  const fontDict = (at: number) =>
    index([[...integer(privateDict.length), ...integer(at), 18]], true);
  const size = top(0, 0, 0).length;
  const start = 5 + size + index(global, true).length;
  const fonts = start + strings.length;
  const variation = fonts + fontDict(0).length;
  return withOutlines(
    "CFF2",
    [
      ...[2, 0, 5, ...u16(size)],
      ...top(start, fonts, variation),
      ...index(global, true),
      ...strings,
      ...fontDict(variation + 2 + store.length),
      ...[...u16(store.length), ...store],
      ...privateDict,
      ...(local.length === 0 ? [] : index(local, true)),
    ],
    [],
  );
}

test("an OpenType font with CFF outlines is accepted and stays OTF", async () => {
  const otf = openTypeCff();
  const direct = await validateFont(otf, "otf");
  assert.equal(direct.format, "otf");
  assert.equal(direct.metadata.variable, false);
  assert.deepEqual(direct.metadata.weights, [400]);
  assert.deepEqual(direct.metadata.scripts, ["Latn", "Arab"]);
  assert.equal((await validateFont(await woff2(otf), "woff2")).format, "otf");
  await rejects(otf, "format_mismatch", "ttf");
  const tables = tablesOf(otf);
  tables.set("CFF ", tables.get("CFF ")!.slice(0, 60));
  await rejects(build(tables, 0x4f54544f), "malformed_font", "otf");
});

test("the stored font drops bytecode and unknown tables, and validates again", async () => {
  const hostile = edited(cairo, (tables) => {
    tables.set("fpgm", new Uint8Array([0xb0, 0x00, 0x2c]));
    tables.set("SVG ", new Uint8Array(Buffer.from("<svg onload='x'/>")));
    tables.set("zzzz", new Uint8Array(64).fill(0x41));
  });
  const { bytes, metadata } = await validateFont(hostile, "ttf");
  const tags = [...parseSfnt(bytes).tables.keys()];
  assert.deepEqual(
    tags.filter((tag) => !KEPT_TABLES.includes(tag)),
    [],
  );
  assert.ok(tags.includes("GSUB") && tags.includes("fvar"));
  assert.equal(Buffer.from(bytes).includes("onload"), false);
  assert.deepEqual((await validateFont(bytes, "ttf")).metadata, metadata);
});

test("a script needs every letter, distinct glyphs and, for Arabic, joining forms", async () => {
  const scripts = async (change: (tables: Tables) => void) =>
    (await validateFont(edited(cairo, change), "ttf")).metadata.scripts;
  const distinct = (letters: readonly number[]) =>
    letters.map((code, index) => [code, index + 3] as const);

  assert.deepEqual(await scripts((t) => t.set("cmap", cmap(distinct(LATIN)))), ["Latn"]);
  assert.deepEqual(await scripts((t) => t.set("cmap", cmap(distinct(ARABIC)))), ["Arab"]);
  // One missing letter, or one mapped to .notdef or past the last glyph.
  for (const glyph of [null, 0, 60_000])
    assert.deepEqual(
      await scripts((t) =>
        t.set(
          "cmap",
          cmap([
            ...distinct(LATIN),
            ...distinct(ARABIC).flatMap(([code, id]) =>
              code !== 0x639
                ? [[code, id] as const]
                : glyph === null
                  ? []
                  : [[code, glyph] as const],
            ),
          ]),
        ),
      ),
      ["Latn"],
    );
  // A blank or boxed placeholder font.
  assert.deepEqual(
    await scripts((t) => t.set("cmap", cmap([...LATIN, ...ARABIC].map((code) => [code, 3])))),
    [],
  );
  // Letters without joining behaviour are not readable Arabic.
  assert.deepEqual(
    await scripts((t) => {
      t.set("cmap", cmap(distinct(ARABIC)));
      t.delete("GSUB");
    }),
    [],
  );
  // Presentation forms let the shaper join letters without GSUB.
  assert.deepEqual(
    await scripts((t) => {
      t.set("cmap", cmap(distinct([...ARABIC, ...span(0xfe80, 0xfef4)])));
      t.delete("GSUB");
    }),
    ["Arab"],
  );
});

test("declared names are bounded plain text and only web license links are kept", async () => {
  const name = (records: readonly (readonly [number, string])[]) => {
    const strings = records.map(([, text]) => Buffer.from(text, "utf16le").swap16());
    const out = Buffer.alloc(6 + records.length * 12 + strings.reduce((n, s) => n + s.length, 0));
    out.writeUInt16BE(records.length, 2);
    out.writeUInt16BE(6 + records.length * 12, 4);
    let offset = 0;
    records.forEach(([id], index) => {
      const at = 6 + index * 12;
      [3, 1, 0x409, id, strings[index]!.length, offset].forEach((v, i) =>
        out.writeUInt16BE(v, at + i * 2),
      );
      strings[index]!.copy(
        out,
        out.length - strings.slice(index).reduce((n, s) => n + s.length, 0),
      );
      offset += strings[index]!.length;
    });
    return new Uint8Array(out);
  };
  const read = async (records: readonly (readonly [number, string])[]) =>
    (
      await validateFont(
        edited(cairo, (t) => t.set("name", name(records))),
        "ttf",
      )
    ).metadata;

  const metadata = await read([
    [1, "Legacy"],
    [13, "Line one\nline two"],
    [14, "javascript:alert(1)"],
    [16, "‮Evil\u0000 Name"],
  ]);
  assert.equal(metadata.family, "Evil Name");
  assert.equal(metadata.licenseDescription, "Line one line two");
  assert.equal(metadata.licenseUrl, null);
  assert.equal((await read([[1, "x".repeat(400)]])).family.length, 128);
  await rejects(
    edited(cairo, (t) => t.set("name", name([[1, "\u0000‏"]]))),
    "unusable_metadata",
  );
});

test("files that are not the declared font format are refused", async () => {
  await rejects(new Uint8Array(0), "empty_font");
  await rejects(new Uint8Array(Buffer.from("OT")), "unsupported_format");
  for (const magic of ["ttcf", "wOFF", "true", "%PDF", "<svg"])
    await rejects(new Uint8Array(Buffer.concat([Buffer.from(magic), cairo])), "unsupported_format");
  await rejects(cairo, "format_mismatch", "otf");
  await rejects(cairo, "format_mismatch", "woff2");
  await rejects(await woff2(cairo), "format_mismatch", "ttf");
  await rejects(new Uint8Array(MAX_FONT_UPLOAD_BYTES + 1), "file_size_limit_exceeded");
});

test("truncated fonts and tables are refused", async () => {
  for (const length of [4, 11, 12, 40, 1000, cairo.length >> 1, cairo.length - 64])
    await rejects(cairo.slice(0, length), "malformed_font");
  for (const tag of ["cmap", "head", "hhea", "maxp", "name", "OS/2", "loca", "glyf", "fvar"])
    await rejects(
      edited(cairo, (t) => t.set(tag, t.get(tag)!.slice(0, 5))),
      "malformed_font",
    );
  for (const tag of ["cmap", "glyf", "head", "hmtx", "loca", "maxp", "name", "OS/2", "post"])
    await rejects(
      edited(cairo, (t) => t.delete(tag)),
      "missing_table",
    );
});

test("a layout table the shaper cannot parse is refused, not silently dropped", async () => {
  await rejects(
    edited(cairo, (t) => t.set("GSUB", t.get("GSUB")!.slice(0, 600))),
    "malformed_font",
  );
});

test("a table that does not match its checksum is refused", async () => {
  const { tables } = parseSfnt(cairo);
  for (const tag of ["glyf", "cmap", "head"]) {
    const bytes = cairo.slice();
    bytes[tables.get(tag)!.offset + 4]! ^= 1;
    await rejects(bytes, "checksum_mismatch");
  }
});

test("oversized, overlapping, misaligned and repeated tables are refused", async () => {
  const record = (index: number, field: number) => 12 + index * 16 + field;
  const patched = (change: (view: DataView, bytes: Uint8Array) => void) => {
    const bytes = cairo.slice();
    change(dataView(bytes), bytes);
    return bytes;
  };
  await rejects(
    patched((v) => v.setUint32(record(2, 12), 0xffffffff)),
    "malformed_font",
  );
  await rejects(
    patched((v) => v.setUint32(record(2, 12), cairo.length)),
    "malformed_font",
  );
  await rejects(
    patched((v) => v.setUint32(record(2, 8), v.getUint32(record(1, 8)))),
    "malformed_font",
  );
  await rejects(
    patched((v) => v.setUint32(record(2, 8), v.getUint32(record(2, 8)) + 1)),
    "malformed_font",
  );
  await rejects(
    patched((_v, b) => b.copyWithin(record(2, 0), record(1, 0), record(1, 4))),
    "malformed_font",
  );
  await rejects(
    patched((v) => v.setUint32(record(0, 8), 0)),
    "malformed_font",
  );
  await rejects(
    patched((v) => v.setUint16(4, 0xffff)),
    "table_limit_exceeded",
  );
  await rejects(
    patched((v) => v.setUint16(4, 0)),
    "malformed_font",
  );
});

test("glyph offsets that leave the glyph table are refused", async () => {
  await rejects(
    edited(cairo, (t) => {
      const loca = t.get("loca")!;
      loca.fill(0xff, 8, 12);
    }),
    "malformed_font",
  );
});

const i16 = (...values: number[]) => new Uint8Array(values.flatMap((value) => u16(value & 0xffff)));
const bytesOf = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const BOX = [0, 0, 100, 100];
/** A triangle: contour end, no instructions, three flags, then coordinates. */
const triangle = bytesOf(i16(1, ...BOX, 2, 0), new Uint8Array([1, 1, 1]), new Uint8Array(12));
/** Components placed at the origin. Flags: byte offsets, and more components follow. */
const composite = (...children: number[]) =>
  i16(-1, ...BOX, ...children.flatMap((id, i) => [i + 1 < children.length ? 0x22 : 0x02, id, 0]));

/** A static Cairo whose first glyphs are these. Every other glyph is empty. */
function withGlyphs(...glyphs: readonly Uint8Array[]): Uint8Array {
  return edited(cairo, (tables) => {
    for (const tag of ["gvar", "fvar", "avar", "HVAR", "MVAR", "STAT"]) tables.delete(tag);
    const padded = glyphs.map((glyph) => bytesOf(glyph, new Uint8Array(-glyph.length & 3)));
    let end = 0;
    const ends = padded.map((glyph) => (end += glyph.length));
    const offsets = [0, ...Array.from({ length: cairoGlyphs }, (_, id) => ends[id] ?? end)];
    tables.set("glyf", bytesOf(...padded));
    tables.set("loca", new Uint8Array(offsets.flatMap(u32)));
    dataView(tables.get("head")!).setUint16(50, 1);
  });
}

test("damaged glyphs of a real font are refused", async () => {
  const tables = tablesOf(cairo);
  const loca = dataView(tables.get("loca")!);
  const long = dataView(tables.get("head")!).getUint16(50) === 1;
  const at = (glyph: number) => (long ? loca.getUint32(glyph * 4) : loca.getUint16(glyph * 2) * 2);
  // Glyph 1 has two contours. Glyph 2 is a composite, and its first component is at byte 12.
  for (const damage of [
    (glyf: Uint8Array) => dataView(glyf).setUint16(at(1) + 10, 0xfffe),
    (glyf: Uint8Array) => dataView(glyf).setUint16(at(1) + 12, 0xfffe),
    (glyf: Uint8Array) => glyf.fill(0xff, at(1) + 10, at(2)),
    (glyf: Uint8Array) => dataView(glyf).setUint16(at(2) + 12, 2),
    (glyf: Uint8Array) => dataView(glyf).setUint16(at(2) + 12, 65_000),
  ]) {
    await rejects(
      edited(cairo, (t) => damage(t.get("glyf")!)),
      "malformed_font",
    );
  }
});

test("a simple glyph must hold its contours, instructions, flags and coordinates", async () => {
  await validateFont(withGlyphs(triangle), "ttf");
  const flags = (...values: number[]) => new Uint8Array(values);
  for (const [name, glyph] of Object.entries({
    "no bounding box": i16(1, 0, 0, 100),
    "unknown negative contour count": i16(-2, ...BOX, 0, 0),
    "contour ends that repeat": bytesOf(
      i16(2, ...BOX, 2, 2, 0),
      flags(1, 1, 1),
      flags(...BOX, ...BOX),
    ),
    "contour ends that fall": bytesOf(
      i16(2, ...BOX, 2, 1, 0),
      flags(1, 1, 1),
      flags(...BOX, ...BOX),
    ),
    "more contours than bytes": i16(0x7fff, ...BOX, 0),
    "instructions past the end": bytesOf(
      i16(1, ...BOX, 2, 400),
      flags(1, 1, 1),
      new Uint8Array(12),
    ),
    "a flag that repeats past the last point": bytesOf(
      i16(1, ...BOX, 2, 0),
      flags(9, 3),
      new Uint8Array(16),
    ),
    "missing coordinates": bytesOf(i16(1, ...BOX, 2, 0), flags(1, 1, 1), new Uint8Array(8)),
  }))
    await assert.rejects(validateFont(withGlyphs(glyph), "ttf"), { code: "malformed_font" }, name);
});

test("composite glyphs cannot loop, leave the font or multiply without limit", async () => {
  const chain = (levels: number) =>
    Array.from({ length: levels }, (_, id) => composite(id + 1)).concat(triangle);
  await validateFont(withGlyphs(composite(1, 1), triangle), "ttf");
  await validateFont(withGlyphs(...chain(16)), "ttf");
  for (const [glyphs, code] of [
    [[composite(0)], "malformed_font"],
    [[composite(1), composite(2), composite(0)], "malformed_font"],
    [[composite(cairoGlyphs)], "malformed_font"],
    [[composite(1).slice(0, 12), triangle], "malformed_font"],
    // Another component is announced but the glyph ends.
    [[i16(-1, ...BOX, 0x22, 1, 0), triangle], "malformed_font"],
    // Aligns with a point that the component does not have.
    [[i16(-1, ...BOX, 0x01, 1, 0, 50), triangle], "malformed_font"],
    // Instructions that the glyph does not hold.
    [[i16(-1, ...BOX, 0x102, 1, 0, 900), triangle], "malformed_font"],
    [chain(17), "resource_limit_exceeded"],
    [
      chain(17)
        .reverse()
        .map((_, id) => (id === 0 ? triangle : composite(id - 1))),
      "resource_limit_exceeded",
    ],
    // Eleven doublings: 2,046 components from a few bytes.
    [
      Array.from({ length: 11 }, (_, id) => composite(id + 1, id + 1)).concat(triangle),
      "resource_limit_exceeded",
    ],
  ] as const)
    await rejects(withGlyphs(...glyphs), code);
});

/** Operands for small numbers. */
const n = (...values: number[]) => values.map((value) => value + 139);
const [RLINETO, CALLSUBR, RETURN, ENDCHAR, BLEND, HINTMASK, RMOVETO, HSTEM, CALLGSUBR, VSINDEX] = [
  5, 10, 11, 14, 16, 19, 21, 1, 29, 15,
];

test("CFF charstrings must be complete, balanced and bounded", async () => {
  const line = [...n(1, 1), RMOVETO, ...n(5, 5), RLINETO];
  for (const valid of [
    { glyph: [...line, ENDCHAR] },
    { glyph: [...n(50, 1, 1), RMOVETO, ...n(5, 5), RLINETO, ENDCHAR] },
    { glyph: [...n(1, 9), HSTEM, ...n(1, 9), HINTMASK, 0xc0, ...line, ENDCHAR] },
    { glyph: [...n(1, 4, 2), 12, 12, RMOVETO, ENDCHAR] },
    // The bias of a short subroutine list is 107.
    { glyph: [...line, ...n(-107), CALLSUBR, ENDCHAR], local: [[...n(5, 5), RLINETO, RETURN]] },
    { glyph: [...n(-107), CALLGSUBR], global: [[...line, ENDCHAR]] },
  ])
    await validateFont(openTypeCff(valid), "otf");

  const refused: Record<string, Charstrings> = {
    "no endchar": { glyph: line },
    "a truncated number": { glyph: [28, 1] },
    "an undefined operator": { glyph: [2, ENDCHAR] },
    "a line without its operands": { glyph: [...n(1, 1), RMOVETO, ...n(5), RLINETO, ENDCHAR] },
    "a line before any contour": { glyph: [...n(5, 5), RLINETO, ENDCHAR] },
    "an empty stack": { glyph: [CALLSUBR, ENDCHAR], local: [[RETURN]] },
    "a full stack": { glyph: [...n(...Array<number>(49).fill(1)), ENDCHAR] },
    "a mask without stems": { glyph: [HINTMASK, ENDCHAR] },
    "a mask past the end": { glyph: [...n(1, 9), HSTEM, HINTMASK] },
    "too many stems": {
      glyph: [
        ...Array<number[]>(97)
          .fill([...n(1, 9), HSTEM])
          .flat(),
        ENDCHAR,
      ],
    },
    "a missing subroutine": { glyph: [...n(-106), CALLSUBR, ENDCHAR], local: [[RETURN]] },
    "a subroutine that calls itself": {
      glyph: [...n(-107), CALLSUBR, ENDCHAR],
      local: [[...n(-107), CALLSUBR, RETURN]],
    },
    "a subroutine without a return": { glyph: [...n(-107), CALLSUBR, ENDCHAR], local: [n(1)] },
    "a CFF2 operator": { glyph: [...n(0), VSINDEX, ENDCHAR] },
  };
  for (const [name, charstrings] of Object.entries(refused))
    await assert.rejects(
      validateFont(openTypeCff(charstrings), "otf"),
      { code: "malformed_font" },
      name,
    );
});

test("CFF2 charstrings are checked with their variation data", async () => {
  // Two regions, so each blended value has a default and two deltas.
  const blended = [...n(1, 1, 0, 0, 0, 0, 2), BLEND, RMOVETO, ...n(5, 5), RLINETO];
  const { metadata } = await validateFont(openTypeCff2({ glyph: blended }), "otf");
  assert.equal(metadata.variable, true);
  await validateFont(openTypeCff2({ glyph: [...n(0), VSINDEX, ...blended] }), "otf");
  await validateFont(
    openTypeCff2({
      glyph: [...n(-107), CALLSUBR],
      local: [[...n(-107), CALLGSUBR]],
      global: [blended],
    }),
    "otf",
  );
  for (const [name, glyph] of Object.entries({
    "missing deltas": [...n(1, 1, 0, 0, 2), BLEND, RMOVETO],
    "a missing variation block": [...n(1), VSINDEX, ...blended],
    "a CFF end operator": [...blended, ENDCHAR],
    "operands left over": n(1),
  }))
    await assert.rejects(
      validateFont(openTypeCff2({ glyph }), "otf"),
      { code: "malformed_font" },
      name,
    );
});

test("a font has one outline format", async () => {
  const cff = tablesOf(openTypeCff());
  await rejects(
    edited(cairo, (t) => t.set("CFF ", cff.get("CFF ")!)),
    "malformed_font",
  );
  for (const tag of ["glyf", "loca"]) cff.set(tag, tablesOf(cairo).get(tag)!);
  await rejects(build(cff, 0x4f54544f), "malformed_font", "otf");
});

/** The time to refuse a small font that asks for a lot of work. Unbounded, each takes seconds. */
async function refusedQuickly(bytes: Uint8Array, format: FontUploadFormat): Promise<void> {
  const start = performance.now();
  await rejects(bytes, "resource_limit_exceeded", format);
  assert.ok(performance.now() - start < 2000);
}

test("names that share one long text cannot buy unbounded decoding", async () => {
  const shared = (records: number, length: number) => {
    const header = 6 + records * 12;
    const out = Buffer.alloc(header + length);
    out.writeUInt16BE(records, 2);
    out.writeUInt16BE(header & 0xffff, 4);
    for (let index = 0; index < records; index++)
      // Blank license text: no record satisfies the search, so each one would be decoded.
      [3, 1, 0x409, 13, length, 0].forEach((v, i) => out.writeUInt16BE(v, 6 + index * 12 + i * 2));
    return edited(cairo, (t) => t.set("name", new Uint8Array(out)));
  };
  await refusedQuickly(shared(65_535, 8192), "ttf");
  await refusedQuickly(shared(4096, 8192), "ttf");
});

test("character maps that repeat characters cannot buy unbounded mapping", async () => {
  const withCmap = (bytes: Uint8Array) => edited(cairo, (t) => t.set("cmap", bytes));
  // Every group maps all of Unicode.
  const groups = cmap(span(1, 3000).map((glyph) => [0, glyph]));
  for (let index = 0; index < 3000; index++)
    dataView(groups).setUint32(28 + index * 12 + 4, 0x10ffff);
  await refusedQuickly(withCmap(groups), "ttf");
  // Every encoding is the same subtable.
  const subtable = cmap(LATIN.map((code) => [code, 3])).slice(12);
  const encodings = 5000;
  const records = Array.from({ length: encodings }, () => [
    ...[...u16(3), ...u16(10)],
    ...u32(4 + encodings * 8),
  ]);
  await refusedQuickly(
    withCmap(new Uint8Array([...u16(0), ...u16(encodings), ...records.flat(), ...subtable])),
    "ttf",
  );
  // Every variation selector lists the same default ranges.
  const selectors = 2000;
  const ranges = 2000;
  const variations = [
    ...[...u16(14), ...u32(14 + selectors * 11 + ranges * 4), ...u32(selectors)],
    ...span(1, selectors).flatMap((id) => [0, ...u16(id), ...u32(10 + selectors * 11), ...u32(0)]),
    ...u32(ranges),
    ...Array<number>(ranges * 4).fill(0),
  ];
  const latin = [...u16(3), ...u16(10), ...u32(20)];
  const selection = [...u16(0), ...u16(5), ...u32(20 + subtable.length)];
  await refusedQuickly(
    withCmap(
      new Uint8Array([...u16(0), ...u16(2), ...selection, ...latin, ...subtable, ...variations]),
    ),
    "ttf",
  );
});

test("charstring subroutines cannot buy unbounded execution", async () => {
  // Each level calls the next 60 times: 60^9 calls from about 1 KB.
  const local = Array.from({ length: 10 }, (_, level) =>
    level === 9
      ? [RETURN!]
      : [
          ...Array<number[]>(60)
            .fill([...n(level + 1 - 107), CALLSUBR!])
            .flat(),
          RETURN!,
        ],
  );
  await refusedQuickly(openTypeCff({ glyph: [...n(-107), CALLSUBR!, ENDCHAR!], local }), "otf");
});

/** A one-table WOFF2 whose directory declares `declared` bytes for the given stream. */
function woff2With(declared: number, content: Uint8Array): Uint8Array {
  const compressed = brotliCompressSync(content, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
  });
  const length: number[] = [declared & 0x7f];
  for (let rest = Math.floor(declared / 128); rest > 0; rest = Math.floor(rest / 128))
    length.unshift((rest & 0x7f) | 0x80);
  const directory = Buffer.from([0x00, ...length]);
  const out = Buffer.alloc(48 + directory.length + compressed.length);
  out.write("wOF2", 0, "latin1");
  out.writeUInt32BE(0x00010000, 4);
  out.writeUInt32BE(out.length, 8);
  out.writeUInt16BE(1, 12);
  out.writeUInt32BE(Math.min(declared + 28, 0xffffffff), 16);
  out.writeUInt32BE(compressed.length, 20);
  directory.copy(out, 48);
  compressed.copy(out, 48 + directory.length);
  return new Uint8Array(out);
}

test("a WOFF2 decompression bomb is refused before it is decoded", async () => {
  const bomb = Buffer.alloc(128 * 1024 * 1024);
  // The stream holds 128 MiB in a few hundred bytes and the directory hides it.
  const hidden = woff2With(1024, bomb);
  assert.ok(hidden.byteLength < 4096);
  const before = process.memoryUsage().arrayBuffers;
  await rejects(hidden, "decompression_limit_exceeded", "woff2");
  assert.ok(process.memoryUsage().arrayBuffers - before < 32 * 1024 * 1024);
  // The directory admits it.
  await rejects(woff2With(bomb.byteLength, bomb), "decompression_limit_exceeded", "woff2");
  // The total is small, but one table length is not.
  const lying = woff2With(MAX_FONT_BYTES + 1, new Uint8Array(16));
  dataView(lying).setUint32(16, 1024);
  await rejects(lying, "decompression_limit_exceeded", "woff2");
});

test("a damaged WOFF2 is refused", async () => {
  const font = await woff2(inter);
  assert.doesNotThrow(() => checkWoff2(font));
  await rejects(font.slice(0, 40), "malformed_font", "woff2");
  await rejects(font.slice(0, font.length - 100), "malformed_font", "woff2");
  const flipped = font.slice();
  flipped.fill(0xff, flipped.length >> 1, (flipped.length >> 1) + 64);
  await rejects(flipped, "malformed_font", "woff2");
  await rejects(woff2With(2048, new Uint8Array(1024)), "malformed_font", "woff2");
  const collection = font.slice();
  collection.set(Buffer.from("ttcf"), 4);
  await rejects(collection, "unsupported_format", "woff2");
});

test("random damage behind valid checksums is a verdict, never a crash", async () => {
  let state = 0x2f6e2b1;
  const random = (limit: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state % limit;
  };
  const tags = [...tablesOf(cairo).keys()];
  for (let round = 0; round < 40; round++) {
    const bytes = edited(cairo, (tables) => {
      const data = tables.get(tags[round % tags.length]!)!;
      for (let i = 0; i < 6; i++) data[random(Math.min(data.length, 4096))] = random(256);
    });
    try {
      const { bytes: stored } = await validateFont(bytes, "ttf");
      await validateFont(stored, "ttf");
    } catch (error) {
      assert.ok(error instanceof FontRejected, String(error));
    }
  }
});

test("the thread host returns the same verdicts", async () => {
  const validator = new FontValidator();
  const accepted = await validator.validate(inter, "ttf", "account");
  assert.deepEqual(accepted.metadata, bundled("inter").metadata);
  await assert.rejects(validator.validate(inter.slice(0, 5000), "ttf", "account"), {
    code: "malformed_font",
  });
});

test("only a verdict on the font is a rejection", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "font-core-"));
  try {
    const spin = path.join(directory, "spin.cjs");
    const hoard = path.join(directory, "hoard.cjs");
    const crash = path.join(directory, "crash.cjs");
    await writeFile(spin, "for (;;) {}");
    await writeFile(
      hoard,
      "const kept = []; for (;;) kept.push(new Array(1e5).fill(kept.length));",
    );
    await writeFile(crash, "throw new Error('defect');");
    const validate = (thread: string, timeoutMs = 10_000) =>
      new FontValidator({ timeoutMs }, thread).validate(inter, "ttf", "account");
    await assert.rejects(validate(hoard), { code: "resource_limit_exceeded" });
    // An overloaded host and a defect say nothing about the font.
    await assert.rejects(validate(spin, 200), FontValidatorTimeout);
    await assert.rejects(validate(crash), /defect/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("one account cannot hold every validation slot or waiting place", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "font-core-"));
  try {
    const slow = path.join(directory, "slow.cjs");
    await writeFile(
      slow,
      `const { parentPort } = require("node:worker_threads");
       setTimeout(() => parentPort.postMessage({ rejected: "malformed_font" }), 300);`,
    );
    const validator = new FontValidator({ concurrency: 2, waiting: 3, waitingPerAccount: 2 }, slow);
    const order: string[] = [];
    const validate = (account: string) =>
      assert
        .rejects(validator.validate(inter, "ttf", account), FontRejected)
        .then(() => order.push(account));
    const busy = (account: string) =>
      assert.rejects(validator.validate(inter, "ttf", account), FontValidatorBusy);

    const attacker = [validate("a"), validate("a"), validate("a")];
    await busy("a");
    // The second slot is still free for another account, and so is a waiting place.
    const others = [validate("b"), validate("c")];
    await busy("d");
    await Promise.all([...attacker, ...others]);
    assert.equal(order.filter((account) => account === "a").length, 3);
    assert.equal(order.at(-1), "a");
    assert.ok(order.indexOf("b") < 2 && order.indexOf("c") < 4);
    // Every slot was returned.
    await Promise.all([validate("a"), validate("b")]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
