import { brotliDecompressSync } from "node:zlib";
import { FontRejected, MAX_FONT_BYTES } from "@editagent/domain";
import decompress from "wawoff2/decompress.js";
import { dataView, MAX_TABLES, OPENTYPE_CFF, TRUETYPE } from "./sfnt.js";

export const WOFF2_SIGNATURE = 0x774f4632;
const HEADER_BYTES = 48;
/** Indexes of `glyf`, `loca` and `hmtx` in the WOFF2 known-tag list. */
const GLYF = 10;
const LOCA = 11;
const HMTX = 3;

/**
 * Bounds the work before the decoder runs. The directory declares how many bytes the Brotli
 * stream holds; the stream is decompressed once here with that hard output cap, so a stream
 * that holds more, or fewer, is refused without allocating what it asks for.
 */
export function checkWoff2(bytes: Uint8Array): void {
  if (bytes.byteLength < HEADER_BYTES) throw new FontRejected("malformed_font");
  const view = dataView(bytes);
  const flavor = view.getUint32(4);
  // Collections and Apple flavors are not accepted.
  if (flavor !== TRUETYPE && flavor !== OPENTYPE_CFF) throw new FontRejected("unsupported_format");
  if (view.getUint32(8) !== bytes.byteLength || view.getUint16(14) !== 0)
    throw new FontRejected("malformed_font");
  const count = view.getUint16(12);
  if (count === 0) throw new FontRejected("malformed_font");
  if (count > MAX_TABLES) throw new FontRejected("table_limit_exceeded");
  if (view.getUint32(16) > MAX_FONT_BYTES) throw new FontRejected("decompression_limit_exceeded");

  let at = HEADER_BYTES;
  const base128 = (): number => {
    let value = 0;
    for (let index = 0; index < 5; index++) {
      const byte = view.getUint8(at++);
      if (index === 0 && byte === 0x80) throw new FontRejected("malformed_font");
      value = value * 128 + (byte & 0x7f);
      if (value > 0xffffffff) throw new FontRejected("malformed_font");
      if ((byte & 0x80) === 0) return value;
    }
    throw new FontRejected("malformed_font");
  };
  let original = 0;
  let stream = 0;
  for (let index = 0; index < count; index++) {
    const flags = view.getUint8(at++);
    const known = flags & 0x3f;
    if (known === 0x3f) at += 4;
    const version = flags >> 6;
    const outline = known === GLYF || known === LOCA;
    const transformed = outline ? version === 0 : version !== 0;
    if (
      outline ? version !== 0 && version !== 3 : version !== 0 && !(known === HMTX && version === 1)
    )
      throw new FontRejected("malformed_font");
    const length = base128();
    const stored = transformed ? base128() : length;
    if (known === LOCA && transformed && stored !== 0) throw new FontRejected("malformed_font");
    original += length;
    stream += stored;
  }
  if (original > MAX_FONT_BYTES || stream > MAX_FONT_BYTES)
    throw new FontRejected("decompression_limit_exceeded");
  const compressed = view.getUint32(20);
  if (stream === 0 || compressed === 0 || at + compressed > bytes.byteLength)
    throw new FontRejected("malformed_font");
  let decoded: number;
  try {
    decoded = brotliDecompressSync(bytes.subarray(at, at + compressed), {
      maxOutputLength: stream,
    }).byteLength;
  } catch (error) {
    throw new FontRejected(
      (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE"
        ? "decompression_limit_exceeded"
        : "malformed_font",
    );
  }
  if (decoded !== stream) throw new FontRejected("malformed_font");
}

export async function decodeWoff2(bytes: Uint8Array): Promise<Uint8Array> {
  checkWoff2(bytes);
  let sfnt: Uint8Array;
  try {
    // The decoder returns a view of its own memory.
    sfnt = (await decompress(bytes)).slice();
  } catch {
    throw new FontRejected("malformed_font");
  }
  if (sfnt.byteLength > MAX_FONT_BYTES) throw new FontRejected("decompression_limit_exceeded");
  return sfnt;
}
