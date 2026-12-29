import { FONT_SCRIPTS } from "@editagent/domain";
import type { TextFace, TextFaces, TimelineInput } from "./ports.js";
import { FALLBACK_FONTS, renderTexts, roleFont, type DrawnRole } from "./render-text.js";
import type { TimelinePlan } from "./timeline-mapping.js";

/** A registry font, as the API lists it. */
export interface PreviewFont {
  readonly id: string;
  /** The scripts that the font supports as a whole. */
  readonly scripts: readonly string[];
}

const scripts = FONT_SCRIPTS.map(
  (script) => [script, new RegExp(`\\p{Script_Extensions=${script}}`, "u")] as const,
);
const EVERY_CHARACTER = "U+0-10FFFF";
/** Letter forms that a shaper looks up in fonts without joining rules. */
const ARABIC_FORMS = ["U+FB50-FDFF", "U+FE70-FEFF"];

/**
 * The faces of the in-browser preview, named by registry id. The renderer reads the characters of
 * every font file; a browser cannot, so this follows its rule with the scripts of the registry:
 * the chosen font draws the text, and characters of a script that it does not support come from
 * the first fallback that does. A role without a chosen font uses the installed fonts.
 */
export function previewTextFaces(
  input: TimelineInput,
  plan: TimelinePlan,
  fonts: readonly PreviewFont[],
): TextFaces {
  const texts = renderTexts(input, plan);
  const faces = (role: DrawnRole): TextFace[] => {
    const id = roleFont(input, role);
    if (id === null || texts[role].length === 0) return [];
    const chosen = fonts.find((font) => font.id === id);
    if (!chosen) throw new Error("The chosen font is not in the registry.");
    const chain = [
      chosen,
      ...FALLBACK_FONTS.flatMap((name) => fonts.filter((font) => font.id === name)),
    ];
    const fallback = new Map<string, Set<string>>();
    for (const character of new Set(texts[role].join(""))) {
      const needed = scripts.flatMap(([script, test]) => (test.test(character) ? [script] : []));
      const font = chain.find((candidate) => needed.some((s) => candidate.scripts.includes(s)));
      if (!font || font === chosen) continue;
      const ranges = fallback.get(font.id) ?? new Set();
      ranges.add(`U+${character.codePointAt(0)!.toString(16).toUpperCase()}`);
      if (needed.includes("Arab")) for (const form of ARABIC_FORMS) ranges.add(form);
      fallback.set(font.id, ranges);
    }
    return [
      // First, so that the chosen font never draws part of a script that it does not support.
      ...[...fallback].map(([name, ranges]) => ({ name, unicodeRange: [...ranges].join(",") })),
      { name: chosen.id, unicodeRange: EVERY_CHARACTER },
    ];
  };
  return { captions: faces("captions"), titles: faces("titles") };
}
