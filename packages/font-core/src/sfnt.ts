import { FontRejected } from "@editagent/domain";

export interface SfntTable {
  readonly tag: string;
  readonly offset: number;
  readonly length: number;
}

export interface Sfnt {
  readonly format: "ttf" | "otf";
  readonly bytes: Uint8Array;
  readonly tables: ReadonlyMap<string, SfntTable>;
}

/** Real fonts carry about 15 to 30 tables. */
export const MAX_TABLES = 64;
export const TRUETYPE = 0x00010000;
export const OPENTYPE_CFF = 0x4f54544f;

/**
 * Reads the container only. Every table is inside the file, 4-byte aligned, listed once in
 * ascending tag order, overlaps no other table and matches its checksum.
 */
export function parseSfnt(bytes: Uint8Array): Sfnt {
  if (bytes.byteLength < 12) throw new FontRejected("malformed_font");
  const view = dataView(bytes);
  const version = view.getUint32(0);
  if (version !== TRUETYPE && version !== OPENTYPE_CFF)
    throw new FontRejected("unsupported_format");
  const count = view.getUint16(4);
  if (count > MAX_TABLES) throw new FontRejected("table_limit_exceeded");
  const headerEnd = 12 + count * 16;
  if (count === 0 || headerEnd > bytes.byteLength) throw new FontRejected("malformed_font");

  const tables = new Map<string, SfntTable>();
  let previous = "";
  for (let index = 0; index < count; index++) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(...bytes.subarray(record, record + 4));
    const offset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    if (
      !/^[\x20-\x7e]{4}$/.test(tag) ||
      tag <= previous ||
      offset % 4 !== 0 ||
      offset < headerEnd ||
      offset + length > bytes.byteLength
    )
      throw new FontRejected("malformed_font");
    previous = tag;
    tables.set(tag, { tag, offset, length });
  }
  // Before any checksum work: overlapping tables would let a small file cost a large sum.
  let end = headerEnd;
  for (const table of [...tables.values()].sort((a, b) => a.offset - b.offset)) {
    if (table.length === 0) continue;
    if (table.offset < end) throw new FontRejected("malformed_font");
    end = table.offset + table.length;
  }
  for (let index = 0; index < count; index++) {
    const record = 12 + index * 16;
    const table = tables.get(String.fromCharCode(...bytes.subarray(record, record + 4)))!;
    if (checksum(view, table) !== view.getUint32(record + 4))
      throw new FontRejected("checksum_mismatch");
  }
  return { format: version === TRUETYPE ? "ttf" : "otf", bytes, tables };
}

/** A view of exactly one table. Reading past it throws RangeError. */
export function tableView(font: Sfnt, tag: string): DataView | null {
  const table = font.tables.get(tag);
  return table === undefined
    ? null
    : new DataView(font.bytes.buffer, font.bytes.byteOffset + table.offset, table.length);
}

export function requiredTable(font: Sfnt, tag: string): DataView {
  const view = tableView(font, tag);
  if (view === null || view.byteLength === 0) throw new FontRejected("missing_table");
  return view;
}

export function dataView(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The sum of big-endian words with zero padding. `head` is summed without checkSumAdjustment. */
export function checksum(view: DataView, table: SfntTable): number {
  let sum = 0;
  const end = table.offset + table.length;
  const words = end - (table.length % 4);
  for (let at = table.offset; at < words; at += 4) sum = (sum + view.getUint32(at)) >>> 0;
  let tail = 0;
  for (let at = words; at < words + 4; at++) tail = tail * 256 + (at < end ? view.getUint8(at) : 0);
  if (table.length % 4 !== 0) sum = (sum + tail) >>> 0;
  if (table.tag === "head" && table.length >= 12)
    sum = (sum - view.getUint32(table.offset + 8)) >>> 0;
  return sum;
}
