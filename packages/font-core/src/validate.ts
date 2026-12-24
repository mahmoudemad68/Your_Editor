import {
  FontRejected,
  type FontFormat,
  type FontMetadata,
  type FontUploadFormat,
  MAX_FONT_BYTES,
  MAX_FONT_UPLOAD_BYTES,
} from "@editagent/domain";
import { isBundledFont } from "./bundled.js";
import { readCff } from "./cff.js";
import { readGlyf } from "./glyf.js";
import { readMetadata, REQUIRED_TABLES } from "./metadata.js";
import { requireStatic } from "./profile.js";
import { harfBuzz, KEPT_TABLES, reserialize } from "./reserialize.js";
import { dataView, OPENTYPE_CFF, parseSfnt, type Sfnt, tableView, TRUETYPE } from "./sfnt.js";
import { decodeWoff2, WOFF2_SIGNATURE } from "./woff2.js";
import { Work } from "./work.js";

/** Changes whenever the accepted set or the written bytes change. */
export const FONT_VALIDATOR = "font-core-4-hb-1-6-4";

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
  code?: WebAssembly.Module,
): Promise<ValidatedFont> {
  if (input.byteLength === 0) throw new FontRejected("empty_font");
  if (input.byteLength > MAX_FONT_UPLOAD_BYTES) throw new FontRejected("file_size_limit_exceeded");
  if (input.byteLength < 4 || signature(input) === null)
    throw new FontRejected("unsupported_format");
  if (signature(input) !== declared) throw new FontRejected("format_mismatch");

  try {
    // Only the exact reviewed release of a default font can be variable. A name proves nothing.
    return await rewrite(
      parseSfnt(declared === "woff2" ? await decodeWoff2(input) : input),
      isBundledFont(input),
      code,
    );
  } catch (error) {
    if (error instanceof FontRejected) throw error;
    // Out-of-range reads and WebAssembly traps are both caused by the input.
    if (error instanceof RangeError || error instanceof WebAssembly.RuntimeError)
      throw new FontRejected("malformed_font");
    throw error;
  }
}

async function rewrite(
  source: Sfnt,
  reviewed: boolean,
  code?: WebAssembly.Module,
): Promise<ValidatedFont> {
  const work = new Work();
  if (!reviewed) requireStatic(source);
  // The original must be usable by itself. HarfBuzz would otherwise repair some of it.
  readMetadata(source, work);
  const outlines = readOutlines(source, work);
  const written = await reserialize(source, code ?? (await harfBuzz()), work);
  if (written.byteLength > MAX_FONT_BYTES) throw new FontRejected("resource_limit_exceeded");
  const result = parseSfnt(written);
  if (!reviewed) requireStatic(result);
  if (
    result.format !== source.format ||
    [...result.tables.keys()].some((tag) => !KEPT_TABLES.includes(tag)) ||
    // HarfBuzz drops a table it cannot parse. That font is not intact.
    [...REQUIRED_TABLES, "glyf", "loca", "CFF ", "CFF2", "fvar"].some(
      (tag) => source.tables.has(tag) && !result.tables.has(tag),
    ) ||
    ["GSUB", "GPOS"].some((tag) => hasLookups(source, tag) && !result.tables.has(tag))
  )
    throw new FontRejected("malformed_font");
  // HarfBuzz empties a glyph it cannot parse. Every glyph keeps its contours.
  const kept = readOutlines(result, work);
  if (
    kept.length !== outlines.length ||
    kept.some((contours, glyph) => contours !== outlines[glyph])
  )
    throw new FontRejected("malformed_font");
  return { bytes: written, format: result.format, metadata: readMetadata(result, work) };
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

/** Checks every glyph and returns its contour count. One format only: no outline goes unread. */
function readOutlines(font: Sfnt, work: Work): Int32Array {
  const has = (...tags: string[]) => tags.some((tag) => font.tables.has(tag));
  if (font.format === "ttf" ? has("CFF ", "CFF2") : has("glyf", "loca"))
    throw new FontRejected("malformed_font");
  return font.format === "ttf" ? readGlyf(font, work) : readCff(font, work);
}

function hasLookups(font: Sfnt, tag: string): boolean {
  const view = tableView(font, tag);
  if (view === null) return false;
  const lookups = view.getUint16(8);
  return lookups !== 0 && view.getUint16(lookups) > 0;
}
