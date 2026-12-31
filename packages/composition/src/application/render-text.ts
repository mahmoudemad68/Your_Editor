import {
  isDefaultFont,
  type DEFAULT_FONT_IDS,
  type FontRolesV1,
  type ProjectedCaptionV1,
} from "@editagent/domain";
import { componentKey } from "@editagent/components";
import type { RenderInput, TextFace, TextFaces, TimelineInput } from "./ports.js";
import { mapTimeline, type PlannedComponent, type TimelinePlan } from "./timeline-mapping.js";

/** The roles that a composition draws today. Keywords and metadata have no element yet. */
export type DrawnRole = "captions" | "titles";

/** After the chosen font: Latin designs first, then the Arabic fallback of the registry. */
export const FALLBACK_FONTS = [
  "inter",
  "montserrat",
  "noto-sans-arabic",
  "cairo",
] as const satisfies readonly (typeof DEFAULT_FONT_IDS)[number][];

/** The exact text of a word caption, as the composition lays it out. */
export function captionText(caption: Pick<ProjectedCaptionV1, "lines">): string {
  return caption.lines.map((line) => line.map((word) => word.text.trim()).join(" ")).join("\n");
}

/** The assigned font of a role, or null for the installed one. */
export function roleFont(input: TimelineInput, role: DrawnRole): string | null {
  const roles: Readonly<FontRolesV1> | undefined = input.props.timeline.fontRolesV1;
  return roles?.[role] ?? null;
}

/** Texts that one list of fonts draws. */
export interface TextGroup {
  /** A role, or `name@version` of a component that asks for its own fonts. */
  readonly target: { readonly role: DrawnRole } | { readonly component: string };
  /** The chosen fonts, best first. Empty means the installed font. */
  readonly fonts: readonly string[];
  readonly texts: readonly string[];
}
/** The font that a project chose for its titles wins over the ones of a component. */
const usesOwnFonts = (input: TimelineInput, component: PlannedComponent): boolean =>
  component.fonts.length > 0 && roleFont(input, "titles") === null;

/** Every text that a timeline render draws, by the fonts that draw it. */
export function textGroups(input: TimelineInput, plan: TimelinePlan): TextGroup[] {
  const components = plan.components ?? [],
    own = new Map<string, { fonts: readonly string[]; texts: string[] }>(),
    group = (role: DrawnRole, texts: string[]): TextGroup => {
      const font = roleFont(input, role);
      return { target: { role }, fonts: font === null ? [] : [font], texts };
    };
  for (const component of components.filter((c) => usesOwnFonts(input, c))) {
    const key = componentKey(component),
      entry = own.get(key) ?? { fonts: component.fonts, texts: [] };
    entry.texts.push(...component.texts);
    own.set(key, entry);
  }
  return [
    group("captions", [
      ...(plan.captionsV1 ?? []).map(captionText),
      ...plan.clips.flatMap(({ clip }) => (clip.kind === "caption" ? [clip.text!] : [])),
    ]),
    group(
      "titles",
      components.filter((c) => !usesOwnFonts(input, c)).flatMap((c) => c.texts),
    ),
    ...[...own].map(([component, entry]) => ({ target: { component }, ...entry })),
  ].filter(({ texts }) => texts.length > 0);
}

/** The faces of a render from those of each group. */
export function groupedFaces(
  groups: readonly { readonly target: TextGroup["target"]; readonly faces: readonly TextFace[] }[],
): TextFaces {
  const role = (name: DrawnRole) =>
      groups.find(({ target }) => "role" in target && target.role === name)?.faces ?? [],
    own = groups.flatMap(({ target, faces }) =>
      "component" in target ? [[target.component, faces] as const] : [],
    );
  return {
    captions: role("captions"),
    titles: role("titles"),
    ...(own.length ? { components: Object.fromEntries(own) } : {}),
  };
}
/** Every planned file, once for each use. */
export const plannedFaces = (faces: TextFaces): readonly TextFace[] => [
  ...faces.captions,
  ...faces.titles,
  ...Object.values(faces.components ?? {}).flat(),
];

/** The fonts chosen for text that a render draws, default fonts included. */
export function chosenFontIds(input: RenderInput): string[] {
  if (input.compositionId !== "TimelineV1") return [];
  const { fontRolesV1, componentsV1, tracks } = input.props.timeline,
    joined = tracks.some((track) => track.transitions.some(({ kind }) => kind === "component"));
  if (!fontRolesV1 && !componentsV1 && !joined) return [];
  return [...new Set(textGroups(input, mapTimeline(input)).flatMap(({ fonts }) => fonts))];
}

/**
 * The project fonts that a render has to stage. It follows from the render input alone, so the
 * coordinator and the executor get the same list. A role without text needs no file.
 */
export const projectFontIds = (input: RenderInput): string[] =>
  chosenFontIds(input).filter((id) => !isDefaultFont(id));
