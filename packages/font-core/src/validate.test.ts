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
import { MAX_DICTIONARY_BYTES, readCff } from "./cff.js";
import {
  ARABIC,
  BLEND,
  CALLGSUBR,
  CALLSUBR,
  ENDCHAR,
  HINTMASK,
  HSTEM,
  LATIN,
  RETURN,
  RLINETO,
  RMOVETO,
  VARIATION_TABLES,
  VSINDEX,
  asset,
  build,
  bundled,
  cairo,
  cairoGlyphs,
  type Charstrings,
  cmap,
  edited,
  inter,
  n,
  nestedCalls,
  openTypeCff,
  openTypeCff2,
  sharedCoverage,
  sharedPrivate,
  sharedPrivateOverhead,
  span,
  type Tables,
  tablesOf,
  u16,
  u32,
  variableCairo,
  variableTables,
  withSelectors,
} from "./font-fixtures.js";
import { readGlyf } from "./glyf.js";
import { MAX_CMAP_WORK, readMetadata } from "./metadata.js";
import { harfBuzz, KEPT_TABLES, reserialize } from "./reserialize.js";
import { dataView, parseSfnt, type Sfnt } from "./sfnt.js";
import { validateFont } from "./validate.js";
import {
  type FontSource,
  FontValidator,
  FontValidatorBusy,
  FontValidatorTimeout,
} from "./validator.js";
import { checkWoff2 } from "./woff2.js";
import { MAX_WORK, Work } from "./work.js";

const woff2 = async (bytes: Uint8Array) => (await compress(bytes)).slice();

const source = (bytes: Uint8Array): FontSource => ({
  sha256: createHash("sha256").update(bytes).digest("hex"),
  read: async () => bytes,
});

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

test("bundled Cairo is detected as Arabic with weights 400 to 900", async () => {
  const { metadata, format } = await validateFont(variableCairo, "ttf");
  assert.equal(metadata.family, "Cairo");
  assert.equal(supportsArabic(metadata), true);
  for (const weight of [400, 500, 600, 700, 800, 900]) assert.ok(metadata.weights.includes(weight));
  assert.equal(metadata.variable, true);
  assert.match(metadata.licenseDescription ?? "", /SIL Open Font License/);
  assert.equal(format, "ttf");
});

test("bundled Cairo draws every Arabic letter at each weight from 400 to 900", async () => {
  const hb = await import("harfbuzzjs");
  for (const bytes of [variableCairo, (await validateFont(variableCairo, "ttf")).bytes]) {
    const font = new hb.Font(new hb.Face(new hb.Blob(bytes), 0));
    const drawn = new Map<string, Set<string>>();
    for (const weight of [400, 500, 600, 700, 800, 900]) {
      font.setVariations([new hb.Variation("wght", weight)]);
      for (const code of ARABIC) {
        // Three of the same letter: initial, medial and final where it joins.
        const text = new hb.Buffer();
        text.addText(String.fromCodePoint(code, code, code));
        text.guessSegmentProperties();
        hb.shape(font, text);
        for (const { codepoint: glyph } of text.getGlyphInfos()) {
          assert.notEqual(glyph, 0);
          const outline = font.glyphToPath(glyph);
          assert.notEqual(outline, "");
          const key = `${code} ${glyph}`;
          drawn.set(key, (drawn.get(key) ?? new Set()).add(outline));
        }
      }
    }
    // HarfBuzz draws the default outline when it cannot read a glyph's deltas.
    for (const [glyph, outlines] of drawn) assert.equal(outlines.size, 6, glyph);
  }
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
  assert.ok(tags.includes("GSUB"));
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
  for (const tag of ["cmap", "head", "hhea", "maxp", "name", "OS/2", "loca", "glyf"])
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

/** Cairo whose first glyphs are these. Every other glyph is empty. */
function withGlyphs(...glyphs: readonly Uint8Array[]): Uint8Array {
  return edited(cairo, (tables) => {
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

test("CFF2 outlines are accepted without variation data only", async () => {
  const line = [...n(1, 1), RMOVETO, ...n(5, 5), RLINETO];
  const { metadata, format } = await validateFont(openTypeCff2({ glyph: line }), "otf");
  assert.equal(metadata.variable, false);
  assert.equal(format, "otf");
  await validateFont(
    openTypeCff2({
      glyph: [...n(-107), CALLSUBR],
      local: [[...n(-107), CALLGSUBR]],
      global: [line],
    }),
    "otf",
  );
  for (const [name, glyph] of Object.entries({
    "a CFF end operator": [...line, ENDCHAR],
    "operands left over": n(1),
  }))
    await assert.rejects(
      validateFont(openTypeCff2({ glyph }), "otf"),
      { code: "malformed_font" },
      name,
    );
  // None of these has an `fvar` table.
  for (const [name, font] of Object.entries({
    "a variation store": openTypeCff2({ glyph: line }, { variable: true }),
    "a blended value": openTypeCff2({ glyph: [...n(1, 0, 1), BLEND, ...line] }),
    "a variation index": openTypeCff2({ glyph: [...n(0), VSINDEX, ...line] }),
    "a variation index in a dictionary": openTypeCff2({}, { dictionary: [...n(0), 22] }),
    "a blended value in a dictionary": openTypeCff2({}, { dictionary: [...n(1, 0, 1), 23] }),
  }))
    await assert.rejects(validateFont(font, "otf"), { code: "variable_font_unsupported" }, name);
});

test("an uploaded variable font is refused, with intact or damaged variation data", async () => {
  // Every other bundled font too, once a byte differs from the pinned release.
  for (const { id } of BUNDLED_FONTS)
    await rejects(
      edited(asset(id), (t) => t.set("zzzz", new Uint8Array(4))),
      "variable_font_unsupported",
    );
  // The same font in another container is not the pinned file.
  await rejects(await woff2(variableCairo), "variable_font_unsupported", "woff2");
  // Each glyph's deltas are garbage behind valid checksums.
  await rejects(
    edited(variableCairo, (t) => t.get("gvar")!.fill(0xff, 20 + (cairoGlyphs + 1) * 4)),
    "variable_font_unsupported",
  );
  // Orphaned: no `fvar` says that the font is variable.
  const junk = new Uint8Array(Buffer.from("not a table"));
  for (const tag of [...VARIATION_TABLES, "VARC", "VVAR", "cvar"])
    for (const data of [variableTables.get(tag) ?? junk, junk, new Uint8Array(0)])
      await rejects(
        edited(cairo, (t) => t.set(tag, data)),
        "variable_font_unsupported",
      );
});

test("variation data inside the layout and colour tables is refused", async () => {
  // Version 1.1 and later of these tables end with a 32-bit offset to variation data.
  for (const [tag, minor, at] of [
    ["GSUB", 1, 10],
    ["GPOS", 1, 10],
    ["GDEF", 3, 14],
    ["BASE", 1, 8],
  ] as const)
    await rejects(
      edited(cairo, (t) => {
        const table = t.get(tag) ?? new Uint8Array(16);
        t.set(tag, table);
        dataView(table).setUint16(0, 1);
        dataView(table).setUint16(2, minor);
        dataView(table).setUint32(at, table.length - 4);
      }),
      "variable_font_unsupported",
    );
  for (const at of [26, 30]) {
    const colors = new Uint8Array(40);
    dataView(colors).setUint16(0, 1);
    await validateFont(
      edited(cairo, (t) => t.set("COLR", colors.slice())),
      "ttf",
    );
    dataView(colors).setUint32(at, 34);
    await rejects(
      edited(cairo, (t) => t.set("COLR", colors)),
      "variable_font_unsupported",
    );
  }
});

test("a static font with a style table is accepted, and the table is not stored", async () => {
  // What a tool leaves when it cuts a static file from a variable font: axes and named values.
  const styles = variableTables.get("STAT")!;
  assert.ok(dataView(styles).getUint16(6) > 0);
  const plain = await validateFont(cairo, "ttf");
  for (const table of [
    styles,
    // Version 1.1 with no axes and no names.
    new Uint8Array([...u16(1), ...u16(1), ...Array<number>(16).fill(0)]),
    // The table is not read, so its content does not matter.
    styles.slice(0, 6),
    new Uint8Array(Buffer.from("not a style table")),
    new Uint8Array(0),
  ]) {
    const font = edited(cairo, (t) => t.set("STAT", table));
    const { bytes: stored, metadata } = await validateFont(font, "ttf");
    assert.deepEqual(metadata, plain.metadata);
    // The same bytes as without the table.
    assert.ok(Buffer.from(stored).equals(plain.bytes));
    assert.equal(parseSfnt(stored).tables.has("STAT"), false);
  }
  const compressed = await woff2(edited(cairo, (t) => t.set("STAT", styles)));
  const { bytes: decoded } = await validateFont(compressed, "woff2");
  assert.equal(parseSfnt(decoded).tables.has("STAT"), false);
  assert.equal(KEPT_TABLES.includes("STAT"), false);
  // It does not let variation data in.
  await rejects(
    edited(variableCairo, (t) => t.delete("fvar")),
    "variable_font_unsupported",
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

/**
 * The font hits a work limit. The thread host ends a hang; the test never measures time, because
 * that depends on the machine. Out of memory has the same code, so the tests below also find the
 * exact limit in this thread.
 */
async function hitsWorkLimit(bytes: Uint8Array, format: FontUploadFormat = "ttf"): Promise<void> {
  await assert.rejects(
    new FontValidator({ timeoutMs: 120_000 }).validate(source(bytes), format, "a"),
    {
      code: "resource_limit_exceeded",
    },
  );
}
/** The checks before HarfBuzz, on their own. */
const beforeHarfBuzz = (bytes: Uint8Array) => () => readMetadata(parseSfnt(bytes), new Work());
const LIMIT = { code: "resource_limit_exceeded" };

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
  await hitsWorkLimit(shared(65_535, 8192), "ttf");
  await hitsWorkLimit(shared(4096, 8192), "ttf");
});

test("character maps that repeat characters cannot buy unbounded mapping", async () => {
  const withCmap = (bytes: Uint8Array) => edited(cairo, (t) => t.set("cmap", bytes));
  // Every group maps all of Unicode.
  const groups = cmap(span(1, 3000).map((glyph) => [0, glyph]));
  for (let index = 0; index < 3000; index++)
    dataView(groups).setUint32(28 + index * 12 + 4, 0x10ffff);
  await hitsWorkLimit(withCmap(groups), "ttf");
  // Every encoding is the same subtable.
  const subtable = cmap(LATIN.map((code) => [code, 3])).slice(12);
  const encodings = 5000;
  const records = Array.from({ length: encodings }, () => [
    ...[...u16(3), ...u16(10)],
    ...u32(4 + encodings * 8),
  ]);
  await hitsWorkLimit(
    withCmap(new Uint8Array([...u16(0), ...u16(encodings), ...records.flat(), ...subtable])),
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
  await hitsWorkLimit(
    withCmap(
      new Uint8Array([...u16(0), ...u16(2), ...selection, ...latin, ...subtable, ...variations]),
    ),
    "ttf",
  );
});

test("variation selectors that map nothing are charged for every encoding", async () => {
  // The two attacks of the QA report: 60 encodings share the selectors.
  for (const emptyLists of [false, true]) {
    const attack = withSelectors(600_000, 60, emptyLists);
    assert.throws(beforeHarfBuzz(attack), LIMIT);
    await hitsWorkLimit(attack);
  }
  const noise = new Uint8Array(createHash("shake256", { outputLength: 120_000 }).digest());
  // Padding that does not compress keeps the decoder's own ratio check out of the way.
  const padded = edited(withSelectors(1_380_000, 60), (t) => t.set("zzzz", noise));
  const compressed = await woff2(padded);
  assert.ok(compressed.length < 256 * 1024);
  await hitsWorkLimit(compressed, "woff2");
  // Exactly the limit: the 52 letters and four visits to each selector.
  const selectors = (MAX_CMAP_WORK - LATIN.length) / 4;
  assert.equal(beforeHarfBuzz(withSelectors(selectors, 4))().family, "Cairo");
  assert.throws(beforeHarfBuzz(withSelectors(selectors + 1, 4)), LIMIT);
  // Two counts that do not fit in the table, and whose 32-bit sum is zero.
  assert.throws(
    beforeHarfBuzz(
      edited(withSelectors(1, 2), (t) => {
        const table = t.get("cmap")!;
        dataView(table).setUint32(table.length - 19, 0x80000000);
      }),
    ),
    LIMIT,
  );
});

test("charstring subroutines cannot buy unbounded execution", async () => {
  // Three steps in glyph 1 and one in every other glyph. A subroutine that makes ten calls takes
  // 21 steps, and the last one takes one.
  const steps = cairoGlyphs - 1 + 3 + 21 + 10 * 21 + 100;
  const bounded = parseSfnt(nestedCalls(3, 10));
  assert.equal(readCff(bounded, new Work(), steps).length, cairoGlyphs);
  assert.throws(() => readCff(bounded, new Work(), steps - 1), LIMIT);
  // 60^9 calls from about 1 KB, against a small limit and the real one.
  const bomb = nestedCalls(10, 60);
  assert.throws(() => readCff(parseSfnt(bomb), new Work(), 10_000), LIMIT);
  await hitsWorkLimit(bomb, "otf");
});

const readFonts = (bytes: Uint8Array, work: Work) => readCff(parseSfnt(bytes), work).length;

test("dictionaries that share their bytes are paid for at every read", async () => {
  // The attack of the QA report: 256 font dictionaries name one Private dictionary of 7.5 MB.
  const attack = sharedPrivate(256, 7_500_000);
  const work = new Work();
  assert.throws(() => readFonts(attack, work), LIMIT);
  // It is refused before the dictionary is read once.
  assert.ok(MAX_WORK - work.remaining < 100_000);
  await hitsWorkLimit(attack, "otf");
  const compressed = await woff2(
    build(
      tablesOf(attack).set(
        "zzzz",
        new Uint8Array(createHash("shake256", { outputLength: 90_000 }).digest()),
      ),
      0x4f54544f,
    ),
  );
  assert.ok(compressed.length < 128 * 1024);
  await hitsWorkLimit(compressed, "woff2");

  // Real fonts with 256 dictionaries stay far below the limit, also when they share one.
  await validateFont(sharedPrivate(256, 200), "otf");
  // Exactly the limit: three reads of the shared dictionary and one of each other dictionary.
  const size = (MAX_DICTIONARY_BYTES - sharedPrivateOverhead(3)) / 3;
  assert.equal(readFonts(sharedPrivate(3, size), new Work()), cairoGlyphs);
  assert.throws(() => readFonts(sharedPrivate(3, size + 1), new Work()), LIMIT);
});

test("layout rules that share glyph lists cannot buy unbounded work in HarfBuzz", async () => {
  // Without the count, HarfBuzz reads 1.2 MB of this for three minutes.
  await hitsWorkLimit(sharedCoverage(2000, 1000));
  const small = parseSfnt(sharedCoverage(4, 4));
  const code = await harfBuzz();
  const spent = async (limit: number) => {
    const work = new Work(limit);
    await reserialize(small, code, work);
    return limit - work.remaining;
  };
  // The count does not depend on the machine or on the limit, and the limit is exact.
  const units = await spent(MAX_WORK);
  assert.equal(await spent(units), units);
  await assert.rejects(spent(units - 1), LIMIT);
});

test("every check of a font takes its work from one budget", async () => {
  const stages: Record<string, (font: Sfnt, work: Work) => unknown> = {
    "names and characters": readMetadata,
    outlines: (font, work) => (font.format === "ttf" ? readGlyf : readCff)(font, work),
    HarfBuzz: async (font, work) => reserialize(font, await harfBuzz(), work),
  };
  for (const bytes of [cairo, openTypeCff(), openTypeCff2()])
    for (const [name, stage] of Object.entries(stages)) {
      const work = new Work();
      await stage(parseSfnt(bytes), work);
      assert.ok(work.remaining < MAX_WORK, name);
      await assert.rejects(async () => stage(parseSfnt(bytes), new Work(10)), LIMIT, name);
    }
  // A real font needs a small part of it.
  const work = new Work(MAX_WORK / 16);
  const font = parseSfnt(inter);
  for (const stage of Object.values(stages)) await stage(font, work);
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
  const validator = new FontValidator({ timeoutMs: 120_000 });
  const accepted = await validator.validate(source(inter), "ttf", "account");
  assert.deepEqual(accepted.metadata, bundled("inter").metadata);
  await assert.rejects(validator.validate(source(inter.slice(0, 5000)), "ttf", "account"), {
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
    const validate = (thread: string, timeoutMs = 120_000) =>
      new FontValidator({ timeoutMs }, thread).validate(source(inter), "ttf", "account");
    await assert.rejects(validate(hoard), { code: "resource_limit_exceeded" });
    // An overloaded host and a defect say nothing about the font.
    await assert.rejects(validate(spin, 200), FontValidatorTimeout);
    await assert.rejects(validate(crash), /defect/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

/** Runs `check` with a thread script that answers with this statement. */
async function withThread(
  statement: string,
  check: (thread: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "font-core-"));
  try {
    const thread = path.join(directory, "thread.cjs");
    await writeFile(
      thread,
      `const { parentPort, workerData } = require("node:worker_threads");
       const answer = () => parentPort.postMessage({ rejected: "malformed_font" });
       ${statement}`,
    );
    await check(thread);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("accounts take turns, and each has room for a first request", async () => {
  await withThread("setTimeout(answer, 20);", async (thread) => {
    const validator = new FontValidator({ waitingPerAccount: 2 }, thread);
    const order: string[] = [];
    let reading = 0;
    let mostReads = 0;
    const validate = (account: string) =>
      assert.rejects(
        validator.validate(
          {
            sha256: "ab",
            async read() {
              order.push(account);
              mostReads = Math.max(mostReads, ++reading);
              await new Promise((resolve) => setTimeout(resolve, 5));
              reading--;
              return inter;
            },
          },
          "ttf",
          account,
        ),
        FontRejected,
      );
    // Four accounts run or queue all they can before ten others arrive.
    const attackers = ["a", "b", "c", "d"];
    const others = Array.from({ length: 10 }, (_, id) => `user ${id}`);
    const all = [...attackers, ...attackers, "a", "b"].map(validate);
    for (const account of attackers)
      await assert.rejects(validator.validate(source(inter), "ttf", account), FontValidatorBusy);
    all.push(...others.map(validate));
    await Promise.all(all);
    assert.deepEqual(new Set(order.slice(0, 14)), new Set([...attackers, ...others]));
    assert.equal(order.length, 20);
    // A waiting request is only a reference: bytes are read when a slot is free.
    assert.equal(mostReads, 2);
    // Every slot was returned.
    await Promise.all([validate("a"), validate("b")]);
  });
});

test("turns count slot time, so slow fonts do not crowd out quick ones", async () => {
  await withThread("answer();", async (thread) => {
    let now = 0;
    const order: string[] = [];
    const validator = new FontValidator({ concurrency: 1 }, thread, () => now);
    const validate = (account: string, cost: number) =>
      assert.rejects(
        validator.validate(
          {
            sha256: "ab",
            read: async () => {
              order.push(account);
              now += cost;
              return inter;
            },
          },
          "ttf",
          account,
        ),
        FontRejected,
      );
    await Promise.all([
      ...[1, 2, 3].map(() => validate("slow", 1_000)),
      ...[1, 2].map(() => validate("quick", 10)),
    ]);
    assert.deepEqual(order, ["slow", "quick", "quick", "slow", "slow"]);

    // The time is forgotten, so the order of arrival decides again.
    now += 60 * 60_000;
    order.length = 0;
    await Promise.all([validate("other", 10), validate("slow", 1_000), validate("quick", 10)]);
    assert.deepEqual(order, ["other", "slow", "quick"]);
  });
});

test("waiting is bounded in accounts and in time", async () => {
  await withThread("setTimeout(answer, 300);", async (thread) => {
    const run = (validator: FontValidator, account: string) =>
      validator.validate(source(inter), "ttf", account);
    const small = new FontValidator({ concurrency: 1, accounts: 2 }, thread);
    const admitted = ["a", "b"].map((account) => assert.rejects(run(small, account), FontRejected));
    await assert.rejects(run(small, "c"), FontValidatorBusy);
    await Promise.all(admitted);

    const impatient = new FontValidator({ concurrency: 1, maxWaitMs: 50 }, thread);
    const first = assert.rejects(run(impatient, "a"), FontRejected);
    await assert.rejects(run(impatient, "b"), FontValidatorBusy);
    await first;
    // The place that was given up is not served, and the slot is free.
    await assert.rejects(run(impatient, "c"), FontRejected);
  });
});

test("a font that ran out of time rests for its account and can then be retried", async () => {
  // Font 1 never ends. Only its watchdog waits for real time.
  await withThread("if (workerData.bytes[0] === 1) for (;;) {} else answer();", async (thread) => {
    let now = 0;
    const validator = new FontValidator({ timeoutMs: 3_000 }, thread, () => now);
    let reads = 0;
    const validate = (id: string, account: string, byte = Number(id)) =>
      validator.validate(
        {
          sha256: id,
          read: async () => {
            reads++;
            return new Uint8Array([byte]);
          },
        },
        "ttf",
        account,
      );
    const resting = (left: number) => (error: unknown) =>
      error instanceof FontValidatorTimeout && error.retryAfterMs === left;
    // Both requests are admitted. The one that waits is refused without another run.
    await Promise.all([
      assert.rejects(validate("1", "a"), resting(60_000)),
      assert.rejects(validate("1", "a"), resting(60_000)),
    ]);
    assert.equal(reads, 1);
    // The slot is free, and neither another font nor another account rests.
    await assert.rejects(validate("2", "a"), FontRejected);
    await assert.rejects(validate("1", "b", 2), FontRejected);
    assert.equal(reads, 3);
    now = 59_000;
    await assert.rejects(validate("1", "a"), resting(1_000));
    assert.equal(reads, 3);
    // The host is fast again: the same font gets its verdict.
    now = 60_000;
    await assert.rejects(validate("1", "a", 2), FontRejected);
    assert.equal(reads, 4);
  });
});

test("overlapping requests for the same bytes share one run", async () => {
  const answer = "setTimeout(() => parentPort.postMessage({ font: { run: 1 } }), 300);";
  await withThread(answer, async (thread) => {
    const validator = new FontValidator({ concurrency: 3 }, thread);
    const [first, second, other] = await Promise.all([
      validator.validate(source(inter), "ttf", "a"),
      validator.validate(source(inter), "ttf", "b"),
      // The verdict depends on the declared format too.
      validator.validate(source(inter), "otf", "c"),
    ]);
    assert.equal(first, second);
    assert.notEqual(first, other);
    // Nothing is kept once the run ends.
    assert.notEqual(await validator.validate(source(inter), "ttf", "a"), first);
  });
});
