/** Which fonts the AI may use in a Project, and for which kinds of text (US-408). */
import { DomainError } from "../../kernel/error.js";
import { fontId } from "../../kernel/id.js";

/** The kinds of text that US-407 assigns a font to. A hint never assigns one. */
export const FONT_ROLE_HINTS = ["captions", "titles", "keywords", "metadata"] as const;
export type FontRoleHint = (typeof FONT_ROLE_HINTS)[number];
export const MAX_SELECTED_FONTS = 256;

export interface SelectedFont {
  /** A UUIDv7, or the fixed name of a default font. */
  readonly fontId: string;
  /** Empty means that the person gave no hint. */
  readonly roles: readonly FontRoleHint[];
}
export type FontSelection = readonly SelectedFont[];

/** Checks the shape only. Whether the Project has each font is checked by the caller. */
export function fontSelection(
  values: readonly { readonly fontId: string; readonly roles: readonly string[] }[],
): FontSelection {
  if (values.length > MAX_SELECTED_FONTS)
    throw new DomainError(`At most ${MAX_SELECTED_FONTS} fonts can be selected.`);
  if (new Set(values.map((value) => value.fontId)).size !== values.length)
    throw new DomainError("A font can be selected once.");
  return Object.freeze(
    values.map(({ fontId: id, roles }) => {
      if (
        new Set(roles).size !== roles.length ||
        roles.some((role) => !(FONT_ROLE_HINTS as readonly string[]).includes(role))
      )
        throw new DomainError(`Font role hints must be unique: ${FONT_ROLE_HINTS.join(", ")}.`);
      return Object.freeze({
        fontId: /^[a-z][a-z-]{1,31}$/.test(id) ? id : fontId(id),
        roles: Object.freeze(FONT_ROLE_HINTS.filter((role) => roles.includes(role))),
      });
    }),
  );
}

/**
 * The fonts an agent may see and use. Every reader that gives fonts to an agent applies this rule.
 * Without a saved selection every font is allowed. An empty selection allows none.
 */
export function allowedFonts<T extends { readonly id: string }>(
  fonts: readonly T[],
  selection: FontSelection | null,
): readonly T[] {
  if (selection === null) return fonts;
  const selected = new Set(selection.map((font) => font.fontId));
  return fonts.filter((font) => selected.has(font.id));
}
