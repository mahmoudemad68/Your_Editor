import { isDefaultFont, type FontRolesV1, type ProjectedCaptionV1 } from "@editagent/domain";
import type { RenderInput, TextFaces, TimelineInput } from "./ports.js";
import { mapTimeline, type TimelinePlan } from "./timeline-mapping.js";

/** The roles that a composition draws today. Keywords and metadata have no element yet. */
export type DrawnRole = keyof TextFaces;
export const DRAWN_ROLES = ["captions", "titles"] as const satisfies readonly DrawnRole[];

/** The exact text of a word caption, as the composition lays it out. */
export function captionText(caption: Pick<ProjectedCaptionV1, "lines">): string {
  return caption.lines.map((line) => line.map((word) => word.text.trim()).join(" ")).join("\n");
}

/** Every text that a timeline render draws, by the role that chooses its font. */
export function renderTexts(input: TimelineInput, plan: TimelinePlan): Record<DrawnRole, string[]> {
  const clips = plan.clips.map(({ clip }) => clip);
  return {
    captions: [
      ...(plan.captionsV1 ?? []).map(captionText),
      ...clips.flatMap((clip) => (clip.kind === "caption" ? [clip.text!] : [])),
    ],
    titles: input.props.components.flatMap((component) =>
      component.type === "title-v1" &&
      clips.some((clip) => clip.kind === "graphics" && clip.componentId === component.componentId)
        ? [component.props.text]
        : [],
    ),
  };
}

/** The assigned font of a role, or null for the installed one. */
export function roleFont(input: TimelineInput, role: DrawnRole): string | null {
  const roles: Readonly<FontRolesV1> | undefined = input.props.timeline.fontRolesV1;
  return roles?.[role] ?? null;
}

/**
 * The project fonts that a render has to stage. It follows from the render input alone, so the
 * coordinator and the executor get the same list. A role without text needs no file.
 */
export function projectFontIds(input: RenderInput): string[] {
  if (input.compositionId !== "TimelineV1" || !input.props.timeline.fontRolesV1) return [];
  const texts = renderTexts(input, mapTimeline(input));
  const ids = DRAWN_ROLES.flatMap((role) => {
    const id = texts[role].length > 0 ? roleFont(input, role) : null;
    return id === null || isDefaultFont(id) ? [] : [id];
  });
  return [...new Set(ids)];
}
