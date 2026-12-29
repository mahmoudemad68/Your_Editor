import type { FontScript } from "@editagent/domain";
import { readMetadata } from "./metadata.js";
import { parseSfnt } from "./sfnt.js";
import { Work } from "./work.js";

/** What a font can draw. Only for bytes that the validator accepted, or that ship with the image. */
export interface FontCoverage {
  /** Scripts the font draws completely and, for Arabic, with joined letters. */
  readonly scripts: readonly FontScript[];
  readonly characters: ReadonlySet<number>;
}

/** Reads through the validator's own metadata reader and HarfBuzz, the shaper of the browser. */
export async function readCoverage(bytes: Uint8Array): Promise<FontCoverage> {
  const { scripts } = readMetadata(parseSfnt(bytes), new Work());
  const { Blob, Face } = await import("harfbuzzjs");
  const characters = new Set(new Face(new Blob(bytes)).collectUnicodes());
  return { scripts, characters };
}
