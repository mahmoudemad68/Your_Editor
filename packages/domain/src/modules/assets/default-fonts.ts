import type { FontMetadata, FontTag } from "./font.js";

/** What a caller has to know to choose a font: no file, storage key, licence text or link. */
export interface FontFacts extends Pick<FontMetadata, "family" | "weights" | "styles" | "scripts"> {
  readonly id: string;
  readonly tags: readonly FontTag[];
}
const HUNDREDS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
/** The files are in font-core, where a test compares these facts with them. */
export const DEFAULT_FONTS: readonly FontFacts[] = [
  {
    id: "cairo",
    family: "Cairo",
    weights: [...HUNDREDS.slice(1), 1000],
    styles: ["normal", "oblique"],
    scripts: ["Latn", "Arab"],
    tags: ["modern", "clean"],
  },
  {
    id: "inter",
    family: "Inter",
    weights: HUNDREDS,
    styles: ["normal"],
    scripts: ["Latn", "Cyrl", "Grek"],
    tags: ["modern", "clean"],
  },
  {
    id: "montserrat",
    family: "Montserrat",
    weights: HUNDREDS,
    styles: ["normal"],
    scripts: ["Latn", "Cyrl"],
    tags: ["modern"],
  },
  {
    id: "noto-sans-arabic",
    family: "Noto Sans Arabic",
    weights: HUNDREDS,
    styles: ["normal"],
    scripts: ["Latn", "Arab"],
    tags: ["clean", "educational"],
  },
];
