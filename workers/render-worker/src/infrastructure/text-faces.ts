import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_FONT_IDS } from "@editagent/domain";
import {
  BUNDLED_FONTS,
  MissingGlyphs,
  planFontFaces,
  readBundledFont,
  readCoverage,
  type PlannedFont,
} from "@editagent/font-core";
import type { TextFace, TextFaces, TimelineInput, VerifiedFont } from "../application/ports.js";
import { RenderOutputError } from "../application/render-output-error.js";
import { DRAWN_ROLES, renderTexts, roleFont, type DrawnRole } from "../application/render-text.js";
import { textRuns } from "../application/text-runs.js";
import type { TimelinePlan } from "../application/timeline-mapping.js";

/** Installed in the executor image. The browser finds it by its family name. */
export const INSTALLED_FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";
const INSTALLED = "installed";
/** After the chosen font: Latin designs first, then the Arabic fallback of the registry. */
const FALLBACK = [
  "inter",
  "montserrat",
  "noto-sans-arabic",
  "cairo",
] as const satisfies readonly (typeof DEFAULT_FONT_IDS)[number][];

/**
 * Checks every text of a render against its fonts, before a browser starts. Each character goes
 * to the first font that draws it: the chosen one, the default fonts, then the installed font.
 * Without a chosen font the installed one is first, so those renders look as they always did.
 *
 * `fonts` are verified files in `work`. A default font is copied there only when a text needs it.
 */
export async function planTextFaces(
  input: TimelineInput,
  plan: TimelinePlan,
  fonts: readonly VerifiedFont[],
  work: string,
  installed = INSTALLED_FONT,
): Promise<TextFaces> {
  const texts = renderTexts(input, plan);
  const loaded = new Map<string, Promise<PlannedFont>>();
  const bytesOf = (id: string) => {
    if (id === INSTALLED) return readFile(installed);
    const bundled = BUNDLED_FONTS.find((font) => font.id === id);
    if (bundled) return readBundledFont(bundled);
    const staged = fonts.find((font) => font.fontId === id);
    if (!staged) throw new Error("Render font is not staged.");
    return readFile(path.join(work, staged.name));
  };
  const load = (id: string) => {
    let font = loaded.get(id);
    if (!font)
      loaded.set(id, (font = (async () => ({ id, ...(await readCoverage(await bytesOf(id))) }))()));
    return font;
  };
  const files = new Map<string, string>();
  const fileOf = async (id: string) => {
    const known = fonts.find((font) => font.fontId === id)?.name ?? files.get(id);
    if (known) return known;
    const bundled = BUNDLED_FONTS.find((font) => font.id === id)!;
    const name = `${bundled.sha256}.${bundled.format}`;
    // A project can hold its own copy of a default font. Then the file is already there.
    if (!fonts.some((font) => font.name === name))
      await writeFile(path.join(work, name), await readBundledFont(bundled), {
        flag: "wx",
        mode: 0o600,
      });
    files.set(id, name);
    return name;
  };
  const faces: Record<DrawnRole, TextFace[]> = { captions: [], titles: [] };
  for (const role of DRAWN_ROLES) {
    const text = texts[role].flatMap((value) =>
      textRuns(value).flatMap((run) => (run.emoji ? [] : [run.text])),
    );
    if (text.length === 0) continue;
    const chosen = roleFont(input, role);
    const chain = new Set(chosen ? [chosen, ...FALLBACK, INSTALLED] : [INSTALLED, ...FALLBACK]);
    try {
      const planned = planFontFaces(text, await Promise.all([...chain].map(load)));
      for (const { fontId, unicodeRange } of planned)
        if (fontId !== INSTALLED) faces[role].push({ name: await fileOf(fontId), unicodeRange });
    } catch (error) {
      if (error instanceof MissingGlyphs) throw new RenderOutputError("render_text_glyphs_missing");
      throw error;
    }
  }
  return faces;
}
