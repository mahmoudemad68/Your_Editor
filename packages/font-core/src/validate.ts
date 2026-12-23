import {
  FontRejected,
  type FontFormat,
  type FontMetadata,
  type FontUploadFormat,
  MAX_FONT_BYTES,
  MAX_FONT_UPLOAD_BYTES,
} from "@editagent/domain";
import { readMetadata, REQUIRED_TABLES } from "./metadata.js";
import { KEPT_TABLES, reserialize } from "./reserialize.js";
import { dataView, OPENTYPE_CFF, parseSfnt, type Sfnt, tableView, TRUETYPE } from "./sfnt.js";
import { decodeWoff2, WOFF2_SIGNATURE } from "./woff2.js";

/** Changes whenever the accepted set or the written bytes change. */
export const FONT_VALIDATOR = "font-core-1-hb-1-6-4";

export interface ValidatedFont {
  readonly bytes: Uint8Array;
  readonly format: FontFormat;
  readonly metadata: FontMetadata;
}

/**
 * Validates hostile bytes and returns a rewritten font, or throws FontRejected. Metadata is read
 * from the rewritten font, so it describes what a consumer gets.
 */
export async function validateFont(
  input: Uint8Array,
  declared: FontUploadFormat,
): Promise<ValidatedFont> {
  if (input.byteLength === 0) throw new FontRejected("empty_font");
  if (input.byteLength > MAX_FONT_UPLOAD_BYTES) throw new FontRejected("file_size_limit_exceeded");
  if (input.byteLength < 4 || signature(input) === null)
    throw new FontRejected("unsupported_format");
  if (signature(input) !== declared) throw new FontRejected("format_mismatch");

  let source: Sfnt;
  let written: Uint8Array;
  try {
    source = parseSfnt(declared === "woff2" ? await decodeWoff2(input) : input);
    // The original must be usable by itself. HarfBuzz would otherwise repair some of it.
    readMetadata(source);
    checkGlyphLocations(source);
    written = await reserialize(source);
  } catch (error) {
    if (error instanceof FontRejected) throw error;
    // Out-of-range reads and WebAssembly traps are both caused by the input.
    if (error instanceof RangeError || error instanceof WebAssembly.RuntimeError)
      throw new FontRejected("malformed_font");
    throw error;
  }
  if (written.byteLength > MAX_FONT_BYTES) throw new FontRejected("resource_limit_exceeded");
  const result = parseSfnt(written);
  if (
    result.format !== source.format ||
    [...result.tables.keys()].some((tag) => !KEPT_TABLES.includes(tag)) ||
    // HarfBuzz drops a table it cannot parse. That font is not intact.
    [...REQUIRED_TABLES, "glyf", "loca", "CFF ", "CFF2", "fvar"].some(
      (tag) => source.tables.has(tag) && !result.tables.has(tag),
    ) ||
    glyphCount(result) !== glyphCount(source) ||
    ["GSUB", "GPOS"].some((tag) => hasLookups(source, tag) && !result.tables.has(tag))
  )
    throw new FontRejected("malformed_font");
  return { bytes: written, format: result.format, metadata: readMetadata(result) };
}

function signature(bytes: Uint8Array): FontUploadFormat | null {
  switch (dataView(bytes).getUint32(0)) {
    case TRUETYPE:
      return "ttf";
    case OPENTYPE_CFF:
      return "otf";
    case WOFF2_SIGNATURE:
      return "woff2";
    default:
      return null;
  }
}

function glyphCount(font: Sfnt): number {
  return tableView(font, "maxp")!.getUint16(4);
}

/** TrueType glyph offsets never go backwards or leave `glyf`. */
function checkGlyphLocations(font: Sfnt): void {
  if (font.format !== "ttf") return;
  const loca = tableView(font, "loca")!;
  const long = tableView(font, "head")!.getUint16(50) === 1;
  const limit = tableView(font, "glyf")!.byteLength;
  let previous = 0;
  for (let index = 0, count = glyphCount(font); index <= count; index++) {
    const at = long ? loca.getUint32(index * 4) : loca.getUint16(index * 2) * 2;
    if (at < previous || at > limit) throw new FontRejected("malformed_font");
    previous = at;
  }
}

function hasLookups(font: Sfnt, tag: string): boolean {
  const view = tableView(font, tag);
  if (view === null) return false;
  const lookups = view.getUint16(8);
  return lookups !== 0 && view.getUint16(lookups) > 0;
}
