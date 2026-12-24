import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FontMetadata, FontTag } from "@editagent/domain";

export type BundledFontId = "cairo" | "inter" | "montserrat" | "noto-sans-arabic";

/**
 * A default font, shipped byte for byte as its publisher released it. `metadata` is what the
 * validator reads from the file; a test compares them.
 */
export interface BundledFont {
  readonly id: BundledFontId;
  readonly format: "ttf";
  readonly file: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly license: "OFL-1.1";
  readonly metadata: FontMetadata;
  readonly tags: readonly FontTag[];
  /** Used for Arabic text when the chosen font does not support Arabic. */
  readonly arabicFallback: boolean;
}

const HUNDREDS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const OFL =
  "This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: ";

export const BUNDLED_FONTS: readonly BundledFont[] = [
  {
    id: "cairo",
    format: "ttf",
    file: "cairo/Cairo.ttf",
    sha256: "667c987182391c91f4e57a2f455b1794fb5e3ee6ca4ef3383e86bb690fa9c964",
    byteSize: 599548,
    license: "OFL-1.1",
    metadata: {
      family: "Cairo",
      weights: [...HUNDREDS.slice(1), 1000],
      styles: ["normal", "oblique"],
      scripts: ["Latn", "Arab"],
      variable: true,
      licenseDescription: `${OFL}http://scripts.sil.org/OFL`,
      licenseUrl: "http://scripts.sil.org/OFL",
    },
    tags: ["modern", "clean"],
    arabicFallback: false,
  },
  {
    id: "inter",
    format: "ttf",
    file: "inter/Inter.ttf",
    sha256: "29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031",
    byteSize: 876576,
    license: "OFL-1.1",
    metadata: {
      family: "Inter",
      weights: HUNDREDS,
      styles: ["normal"],
      scripts: ["Latn", "Cyrl", "Grek"],
      variable: true,
      licenseDescription: `${OFL}https://openfontlicense.org`,
      licenseUrl: "https://openfontlicense.org/",
    },
    tags: ["modern", "clean"],
    arabicFallback: false,
  },
  {
    id: "montserrat",
    format: "ttf",
    file: "montserrat/Montserrat.ttf",
    sha256: "0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7",
    byteSize: 744936,
    license: "OFL-1.1",
    metadata: {
      family: "Montserrat",
      weights: HUNDREDS,
      styles: ["normal"],
      scripts: ["Latn", "Cyrl"],
      variable: true,
      licenseDescription: `${OFL}https://openfontlicense.org`,
      licenseUrl: "https://openfontlicense.org/",
    },
    tags: ["modern"],
    arabicFallback: false,
  },
  {
    id: "noto-sans-arabic",
    format: "ttf",
    file: "noto-sans-arabic/NotoSansArabic.ttf",
    sha256: "63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e",
    byteSize: 844676,
    license: "OFL-1.1",
    metadata: {
      family: "Noto Sans Arabic",
      weights: HUNDREDS,
      styles: ["normal"],
      scripts: ["Latn", "Arab"],
      variable: true,
      licenseDescription: `${OFL}https://scripts.sil.org/OFL`,
      licenseUrl: "https://scripts.sil.org/OFL",
    },
    tags: ["clean", "educational"],
    arabicFallback: true,
  },
];

/** Whether these are the reviewed bytes of a default font. */
export function isBundledFont(bytes: Uint8Array): boolean {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return BUNDLED_FONTS.some((font) => font.sha256 === sha256);
}

const assets = path.join(__dirname, "../assets");

/** The bytes of a default font, refused when they are not the pinned release. */
export async function readBundledFont(font: BundledFont): Promise<Buffer> {
  const bytes = await readFile(path.join(assets, font.file));
  if (createHash("sha256").update(bytes).digest("hex") !== font.sha256)
    throw new Error("A bundled font does not match its pinned checksum.");
  return bytes;
}
