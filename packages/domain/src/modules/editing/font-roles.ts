/** Which registered font each kind of text uses (US-407). */
import { DomainError } from "../../kernel/error.js";
import { uuidV7 } from "../../kernel/id.js";
import { object, text } from "./validation.js";

export const FONT_ROLES = Object.freeze(["captions", "titles", "keywords", "metadata"] as const);
export type FontRole = (typeof FONT_ROLES)[number];
/** Fonts that every project may use. They ship with the application and have names, not UUIDs. */
export const DEFAULT_FONT_IDS = Object.freeze([
  "cairo",
  "inter",
  "montserrat",
  "noto-sans-arabic",
] as const);
/** A role holds only the ID of a font. A role that is missing uses the renderer's own font. */
export type FontRolesV1 = Partial<Record<FontRole, string>>;

export function isDefaultFont(id: string): boolean {
  return (DEFAULT_FONT_IDS as readonly string[]).includes(id);
}
export function fontRole(value: unknown): FontRole {
  if (!(FONT_ROLES as readonly unknown[]).includes(value))
    throw new DomainError("Unsupported font role.");
  return value as FontRole;
}
/** The ID of a default font or of a registered font. Whether the project has it is checked by the
 * callers that can read the registry: the tool authority and the renderer. */
export function roleFontId(value: unknown): string {
  const id = text(value);
  return isDefaultFont(id) ? id : uuidV7(id);
}
/** One spelling for every assignment: roles in their fixed order. */
export function restoreFontRoles(value: unknown): FontRolesV1 {
  const data = object(value, [], FONT_ROLES),
    roles: FontRolesV1 = {};
  for (const role of FONT_ROLES)
    if (Object.hasOwn(data, role)) roles[role] = roleFontId(data[role]);
  if (Object.keys(roles).length === 0) throw new DomainError("Font roles need an assignment.");
  return roles;
}
