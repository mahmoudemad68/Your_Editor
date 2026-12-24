import { FontRejected } from "@editagent/domain";
import { type Sfnt, tableView } from "./sfnt.js";

/** Tables that only a variable font uses. */
const VARIATION_TABLES = ["HVAR", "MVAR", "VARC", "VVAR", "avar", "cvar", "fvar", "gvar"];

/** Where a table that static fonts also have can point to variation data: a 32-bit offset. */
const VARIATION_OFFSETS: readonly {
  readonly tag: string;
  readonly version: number;
  readonly at: number;
}[] = [
  { tag: "GDEF", version: 0x00010003, at: 14 },
  { tag: "GPOS", version: 0x00010001, at: 10 },
  { tag: "GSUB", version: 0x00010001, at: 10 },
  { tag: "BASE", version: 0x00010001, at: 8 },
];
/** COLR has a 16-bit version. Its last two offsets are the variation index map and the store. */
const COLR_VARIATION_OFFSETS = [26, 30];

/**
 * Refuses variation data, with or without a usable `fvar`. HarfBuzz and the outline checks do not
 * verify it, so a damaged table would reach the renderer behind an accepted font. CFF2 variation
 * data is refused in `cff.ts`.
 *
 * `STAT` holds names for style axes and no variation data. Tools leave it in the static files that
 * they cut from a variable font, so it is allowed, never read and never stored.
 */
export function requireStatic(font: Sfnt): void {
  if (
    VARIATION_TABLES.some((tag) => font.tables.has(tag)) ||
    VARIATION_OFFSETS.some(({ tag, version, at }) => {
      const view = tableView(font, tag);
      return view !== null && view.getUint32(0) >= version && view.getUint32(at) !== 0;
    }) ||
    hasColorVariations(tableView(font, "COLR"))
  )
    throw new FontRejected("variable_font_unsupported");
}

function hasColorVariations(view: DataView | null): boolean {
  return (
    view !== null &&
    view.getUint16(0) >= 1 &&
    COLR_VARIATION_OFFSETS.some((at) => view.getUint32(at) !== 0)
  );
}
