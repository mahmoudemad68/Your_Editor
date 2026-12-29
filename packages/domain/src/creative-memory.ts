/** US-409: the style decisions that a project keeps, so that later sections and runs repeat them.
 * Every value is closed: a list, a bounded number, a colour or a font ID. The one text is
 * `userPreferences`. It is data for the agent to read and never an instruction. */
import { DomainError } from "./kernel/error.js";
import { hasHiddenText, hasVisibleText } from "./kernel/hidden-text.js";
import { AUDIO_MIX_LIMITS } from "./modules/editing/audio-mix.js";
import { DEFAULT_CAPTION_STYLE, captionStyle } from "./modules/editing/captions.js";
import type { CaptionStyleV1 } from "./modules/editing/captions.js";
import { FONT_ROLES, restoreFontRoles, type FontRolesV1 } from "./modules/editing/font-roles.js";
import { REFRAME_ASPECTS, type ReframeAspect } from "./modules/editing/reframe.js";
import { numeric, object, text } from "./modules/editing/validation.js";
import { MAX_ZOOM_INTENSITY, MIN_ZOOM_INTENSITY } from "./modules/editing/zoom.js";

export const EDITING_STYLES = Object.freeze([
  "minimal",
  "documentary",
  "cinematic",
  "energetic",
] as const);
export const PACINGS = Object.freeze(["slow", "medium", "fast"] as const);
/** The transition kinds of the timeline. */
export const TRANSITION_STYLES = Object.freeze(["cut", "dissolve"] as const);
export const MEMORY_COLORS = Object.freeze(["primary", "accent", "background"] as const);
export const MAX_USER_PREFERENCES = 500;
/** The part of a caption style that has to look the same everywhere. The preset, the margin and the
 * text direction follow the frame and the language, so they are not remembered. */
export const CAPTION_LOOK = Object.freeze([
  "color",
  "background",
  "highlight",
  "outline",
  "outlinePx",
  "shadowPx",
  "font",
  "fontSize",
] as const);
export type CaptionLook = Readonly<Pick<CaptionStyleV1, (typeof CAPTION_LOOK)[number]>>;

export interface CreativeMemoryV1 {
  readonly schemaVersion: "1.0.0";
  readonly editingStyle?: (typeof EDITING_STYLES)[number];
  readonly pacing?: (typeof PACINGS)[number];
  readonly transitionStyle?: (typeof TRANSITION_STYLES)[number];
  readonly aspectRatio?: ReframeAspect;
  readonly fonts?: Readonly<FontRolesV1>;
  readonly captionStyle?: CaptionLook;
  readonly colors?: Readonly<Partial<Record<(typeof MEMORY_COLORS)[number], string>>>;
  readonly zoomIntensity?: number;
  readonly musicGainDb?: number;
  /** Written only by a person. No tool has an argument for it. */
  readonly userPreferences?: string;
}
type Fields = Omit<CreativeMemoryV1, "schemaVersion">;
/** Missing keeps the remembered value and null forgets it. */
export type CreativeMemoryChange = {
  readonly [K in keyof Fields]?: K extends "fonts" | "colors"
    ? { readonly [P in keyof NonNullable<Fields[K]>]?: string | null } | null
    : Fields[K] | null;
};
/** Who decided. `agent_decision` never replaces a remembered value. */
export const MEMORY_ORIGINS = Object.freeze([
  "agent_decision",
  "user_request",
  "user_settings",
] as const);
export type MemoryOrigin = (typeof MEMORY_ORIGINS)[number];

export const EMPTY_CREATIVE_MEMORY: CreativeMemoryV1 = Object.freeze({ schemaVersion: "1.0.0" });

const oneOf =
  <T extends string>(allowed: readonly T[]) =>
  (value: unknown): T => {
    if (!(allowed as readonly unknown[]).includes(value))
      throw new DomainError("Unsupported creative memory value.");
    return value as T;
  };
function look(value: unknown): CaptionLook {
  const style = captionStyle({ ...DEFAULT_CAPTION_STYLE, ...object(value, CAPTION_LOOK) });
  return captionLook(style);
}
export function captionLook(style: CaptionLook): CaptionLook {
  return Object.freeze(
    Object.fromEntries(CAPTION_LOOK.map((key) => [key, style[key]])),
  ) as CaptionLook;
}
function colors(value: unknown): NonNullable<CreativeMemoryV1["colors"]> {
  const data = object(value, [], MEMORY_COLORS),
    result: Record<string, string> = {};
  for (const name of MEMORY_COLORS)
    if (Object.hasOwn(data, name)) {
      const color = data[name];
      if (typeof color !== "string" || color.length !== 7 || !/^#[0-9a-f]{6}$/.test(color))
        throw new DomainError("Unsupported creative memory value.");
      result[name] = color;
    }
  if (!Object.keys(result).length) throw new DomainError("Colors need a value.");
  return Object.freeze(result);
}
function preferences(value: unknown): string {
  const content = text(value);
  // One line of text: nothing that reorders what a person or a log reads. A new text may not hide
  // anything either (`changeCreativeMemory`). An older one may, and is still read, because a project
  // whose memory cannot be read cannot be repaired. No model sees what it hides (agent-core).
  if (
    content.length > MAX_USER_PREFERENCES ||
    /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(content)
  )
    throw new DomainError("Unsupported creative memory value.");
  return content;
}
/** One reader for each field, in the order in which a memory is written. */
const FIELDS: { readonly [K in keyof Fields]-?: (value: unknown) => NonNullable<Fields[K]> } = {
  editingStyle: oneOf(EDITING_STYLES),
  pacing: oneOf(PACINGS),
  transitionStyle: oneOf(TRANSITION_STYLES),
  aspectRatio: oneOf(Object.keys(REFRAME_ASPECTS) as ReframeAspect[]),
  fonts: (value) => Object.freeze(restoreFontRoles(value)),
  captionStyle: look,
  colors,
  zoomIntensity: (value) => numeric(value, MIN_ZOOM_INTENSITY, MAX_ZOOM_INTENSITY),
  musicGainDb: (value) => numeric(value, AUDIO_MIX_LIMITS.minGainDb, AUDIO_MIX_LIMITS.maxGainDb),
  userPreferences: preferences,
};
const FIELD_NAMES = Object.keys(FIELDS) as (keyof Fields)[];

/** A checked, frozen copy. An unknown field is refused, not dropped. */
export function creativeMemory(value: unknown): CreativeMemoryV1 {
  const data = object(value, ["schemaVersion"], FIELD_NAMES);
  if (data.schemaVersion !== "1.0.0") throw new DomainError("Unsupported creative memory version.");
  const result: Record<string, unknown> = { schemaVersion: "1.0.0" };
  for (const name of FIELD_NAMES)
    if (Object.hasOwn(data, name)) result[name] = FIELDS[name](data[name]);
  return Object.freeze(result) as unknown as CreativeMemoryV1;
}
/** Fonts and colors change one role or name at a time, every other field as a whole. New preferences
 * may not hold characters that the next reader of the project cannot see, and need some that this
 * reader does see. Null forgets them. */
export function changeCreativeMemory(
  memory: CreativeMemoryV1,
  change: CreativeMemoryChange,
): CreativeMemoryV1 {
  const next: Record<string, unknown> = { ...memory };
  for (const [name, value] of Object.entries(object(change, [], FIELD_NAMES))) {
    if (value === null) delete next[name];
    else if (name === "fonts" || name === "colors") {
      const parts: Record<string, unknown> = { ...memory[name] };
      const allowed: readonly string[] = name === "fonts" ? FONT_ROLES : MEMORY_COLORS;
      for (const [part, id] of Object.entries(object(value, [], allowed)))
        if (id === null) delete parts[part];
        else parts[part] = id;
      if (Object.keys(parts).length) next[name] = parts;
      else delete next[name];
    } else {
      if (name === "userPreferences" && typeof value === "string") {
        if (hasHiddenText(value))
          throw new DomainError("The preferences have characters that nobody can see.");
        if (!hasVisibleText(value)) throw new DomainError("The preferences have no visible text.");
      }
      next[name] = value;
    }
  }
  return creativeMemory(next);
}
/** Every remembered value by its path, such as `fonts.captions` or `captionStyle.color`. */
export function memoryValues(
  memory: CreativeMemoryV1 | CreativeMemoryChange,
): ReadonlyMap<string, string | number> {
  const values = new Map<string, string | number>();
  for (const name of FIELD_NAMES) {
    const value = memory[name];
    if (value === undefined || value === null) continue;
    if (typeof value !== "object") values.set(name, value);
    else
      for (const [part, inner] of Object.entries(value as Record<string, string | number | null>))
        if (inner !== null) values.set(`${name}.${part}`, inner);
  }
  return values;
}
/** The remembered values that a change would replace, by path. */
export function memoryConflicts(
  memory: CreativeMemoryV1,
  change: CreativeMemoryChange,
): readonly string[] {
  const remembered = memoryValues(memory);
  return [...memoryValues(change)]
    .filter(([path, value]) => remembered.has(path) && remembered.get(path) !== value)
    .map(([path]) => path);
}
