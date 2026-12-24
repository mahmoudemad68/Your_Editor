import { readFile } from "node:fs/promises";
import { FontRejected } from "@editagent/domain";
import { meter } from "./metering.js";
import type { Sfnt } from "./sfnt.js";
import type { Work } from "./work.js";

/**
 * The only tables a rewritten font can hold. TrueType bytecode (`fpgm`, `prep`, `cvt `), SVG
 * documents, embedded bitmaps, AAT state machines, signatures, `STAT` and unknown tables never
 * reach a consumer. HarfBuzz copies variation tables without a full check, so only a pinned
 * bundled font gets here with them: see `profile.ts`.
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

/** Loop iterations and calls in HarfBuzz that cost about one unit of work. They take 2 to 3 ns. */
const FUEL_PER_UNIT = 8;

interface HarfBuzzSubset {
  readonly fuel: WebAssembly.Global<"i32">;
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

let compiled: Promise<WebAssembly.Module> | undefined;

/** Compiling takes longer than validating a font, so a process does it once for all its threads. */
export function harfBuzz(): Promise<WebAssembly.Module> {
  return (compiled ??= readFile(require.resolve("harfbuzzjs/dist/harfbuzz-subset.wasm"))
    .then((bytes) => WebAssembly.compile(meter(bytes)))
    .catch((error: unknown) => {
      compiled = undefined;
      throw error;
    }));
}

/**
 * Writes a new font from HarfBuzz's bounds-checked reading of the old one. HarfBuzz copies glyph
 * outlines without a full check, so `glyf.ts` and `cff.ts` check every outline before and after
 * this step. The module imports nothing and its memory is fixed at 65 MiB, so
 * a fault or an allocation failure ends here as a trap or a null result. The instance is
 * dropped with the call; nothing is freed one by one. Only the compiled code is shared.
 *
 * Tables can share lookups, coverage lists, glyph sets and paints without limit, and HarfBuzz
 * reads them again for each use. Its loops and calls are counted instead: see `metering.ts`.
 */
export async function reserialize(
  font: Sfnt,
  code: WebAssembly.Module,
  work: Work,
): Promise<Uint8Array> {
  const hb = (await WebAssembly.instantiate(code, {})).exports as unknown as HarfBuzzSubset;
  const fuel = work.remaining * FUEL_PER_UNIT;
  hb.fuel.value = fuel;
  try {
    return subset(hb, font);
  } finally {
    // The count is below zero when it ended the run, and this then refuses the font.
    work.charge(Math.ceil((fuel - hb.fuel.value) / FUEL_PER_UNIT));
  }
}

function subset(hb: HarfBuzzSubset, font: Sfnt): Uint8Array {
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
