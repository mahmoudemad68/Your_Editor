import { readFile } from "node:fs/promises";
import { FontRejected } from "@editagent/domain";
import type { Sfnt } from "./sfnt.js";

/**
 * The only tables a stored font can hold. HarfBuzz parses and rewrites each one. TrueType
 * bytecode (`fpgm`, `prep`, `cvt `), SVG documents, embedded bitmaps, AAT state machines,
 * signatures and unknown tables never reach a consumer.
 */
export const KEPT_TABLES: readonly string[] = [
  "CFF ",
  "CFF2",
  "COLR",
  "CPAL",
  "GDEF",
  "GPOS",
  "GSUB",
  "HVAR",
  "MVAR",
  "OS/2",
  "STAT",
  "VORG",
  "VVAR",
  "avar",
  "cmap",
  "fvar",
  "glyf",
  "gvar",
  "head",
  "hhea",
  "hmtx",
  "kern",
  "loca",
  "maxp",
  "name",
  "post",
  "vhea",
  "vmtx",
];

// hb_subset_flags_t and hb_subset_sets_t, HarfBuzz public ABI.
const NO_HINTING = 0x1;
const RETAIN_GIDS = 0x2;
const NAME_LEGACY = 0x8;
const NOTDEF_OUTLINE = 0x40;
const NO_PRUNE_UNICODE_RANGES = 0x100;
const DROP_TABLE_TAG = 3;
const MEMORY_MODE_WRITABLE = 2;

interface HarfBuzzSubset {
  readonly memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(bytes: number): number;
  hb_blob_create(data: number, length: number, mode: number, user: number, free: number): number;
  hb_blob_get_data(blob: number, length: number): number;
  hb_blob_get_length(blob: number): number;
  hb_face_create(blob: number, index: number): number;
  hb_face_reference_blob(face: number): number;
  hb_set_clear(set: number): void;
  hb_set_add(set: number, value: number): void;
  hb_set_invert(set: number): void;
  hb_subset_input_create_or_fail(): number;
  hb_subset_input_keep_everything(input: number): void;
  hb_subset_input_set(input: number, kind: number): number;
  hb_subset_input_set_flags(input: number, flags: number): void;
  hb_subset_or_fail(face: number, input: number): number;
}

/**
 * Writes a new font from HarfBuzz's bounds-checked reading of the old one. HarfBuzz copies glyph
 * outlines and variation deltas without a full check, so `glyf.ts` and `cff.ts` check every
 * outline before and after this step. The module imports nothing and its memory is fixed at 65 MiB, so
 * a fault or an allocation failure ends here as a trap or a null result. The instance is
 * dropped with the call; nothing is freed one by one.
 */
export async function reserialize(font: Sfnt): Promise<Uint8Array> {
  const module = await WebAssembly.compile(
    await readFile(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm")),
  );
  const hb = (await WebAssembly.instantiate(module, {})).exports as unknown as HarfBuzzSubset;
  hb._initialize();
  const data = hb.malloc(font.bytes.byteLength);
  if (data === 0) throw new FontRejected("resource_limit_exceeded");
  new Uint8Array(hb.memory.buffer).set(font.bytes, data);
  const face = hb.hb_face_create(
    hb.hb_blob_create(data, font.bytes.byteLength, MEMORY_MODE_WRITABLE, 0, 0),
    0,
  );
  const input = hb.hb_subset_input_create_or_fail();
  if (input === 0) throw new FontRejected("resource_limit_exceeded");
  hb.hb_subset_input_keep_everything(input);
  hb.hb_subset_input_set_flags(
    input,
    NO_HINTING | RETAIN_GIDS | NAME_LEGACY | NOTDEF_OUTLINE | NO_PRUNE_UNICODE_RANGES,
  );
  const dropped = hb.hb_subset_input_set(input, DROP_TABLE_TAG);
  hb.hb_set_clear(dropped);
  for (const tag of KEPT_TABLES) hb.hb_set_add(dropped, Buffer.from(tag, "latin1").readUInt32BE());
  hb.hb_set_invert(dropped);
  const result = hb.hb_subset_or_fail(face, input);
  if (result === 0) throw new FontRejected("malformed_font");
  const blob = hb.hb_face_reference_blob(result);
  const start = hb.hb_blob_get_data(blob, 0);
  const output = new Uint8Array(hb.memory.buffer).slice(start, start + hb.hb_blob_get_length(blob));
  if (output.byteLength === 0) throw new FontRejected("malformed_font");
  return output;
}
