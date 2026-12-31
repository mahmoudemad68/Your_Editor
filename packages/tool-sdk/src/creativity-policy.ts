/** US-410: how much creative freedom a run has. This table is the only source. The registry uses it to
 * choose what a run sees, and the run guard and the executor use it to refuse a call. */
import type { ComponentCategory } from "@editagent/domain";
import type { LoopConfiguration } from "@editagent/schemas";
import type { AssetSearchCategory } from "./asset-search.js";
import { ToolError, freeze } from "./validation.js";

export type CreativityLevel = LoopConfiguration["creator"]["creativity"];
/** What a tool does to the video, as its creator sees it. The manifest capabilities are coarser. */
export type ToolCategory =
  | "cleanup"
  | "cut"
  | "caption"
  | "audio"
  | "typography"
  | "framing"
  | "speed"
  | "motion_graphics"
  | "transition"
  | "b_roll"
  // Style decisions that a project remembers (US-409). Its fields have the levels of `MEMORY_FIELDS`.
  | "memory"
  // Looks something up and edits nothing (US-412). `ASSET_SOURCES` has the levels of its arguments.
  | "search";
/** Asset sources of a run: the project itself and the asset registry (US-411). There is no internet source before US-520. */
export type AssetSource =
  "project_upload" | "library_music" | "library_sound_effect" | "library_image" | "library_b_roll";

export interface CreativityPolicy {
  readonly tools: readonly ToolCategory[];
  readonly components: readonly ComponentCategory[];
  readonly assetSources: readonly AssetSource[];
}
const conservative: CreativityPolicy = {
  tools: ["cleanup", "cut", "caption", "audio", "memory", "search"],
  components: [],
  assetSources: ["project_upload", "library_music"],
};
const balanced: CreativityPolicy = {
  tools: [...conservative.tools, "typography", "framing", "motion_graphics", "b_roll"],
  components: ["text", "lower_third", "callout", "progress"],
  assetSources: [...conservative.assetSources, "library_image", "library_b_roll"],
};
const creative: CreativityPolicy = {
  tools: [...balanced.tools, "speed", "transition"],
  components: [...balanced.components, "title", "transition", "layout", "background"],
  assetSources: [...balanced.assetSources, "library_sound_effect"],
};
/** Each level contains the one before it. A level of the run schema without a row does not compile. */
export const CREATIVITY_POLICY: Readonly<Record<CreativityLevel, CreativityPolicy>> = freeze({
  conservative,
  balanced,
  creative,
});

/** Every reviewed tool by name. A tool without an entry is refused at every level. */
export const TOOL_CATEGORIES: ReadonlyMap<string, ToolCategory> = new Map<string, ToolCategory>([
  ["editing.remove-ranges", "cleanup"],
  ["editing.trim-video", "cut"],
  ["editing.split-video", "cut"],
  ["editing.concat-clips", "cut"],
  ["editing.select-highlights", "cut"],
  ["editing.add-caption", "caption"],
  ["editing.update-caption-style", "caption"],
  ["editing.normalize-audio", "audio"],
  ["editing.add-music", "audio"],
  ["editing.select-music", "audio"],
  ["editing.mix-audio", "audio"],
  ["editing.set-font-role", "typography"],
  ["editing.crop-video", "framing"],
  ["editing.resize-video", "framing"],
  ["editing.reframe-video", "framing"],
  ["editing.change-speed", "speed"],
  // A camera move that the source does not have.
  ["editing.add-zoom", "motion_graphics"],
  // Their arguments name component categories, and those have levels of their own.
  ["components.list-components", "motion_graphics"],
  ["editing.add-component", "motion_graphics"],
  // The same level as the component category `transition`, which every call of it takes.
  ["editing.add-transition", "transition"],
  ["editing.insert-broll", "b_roll"],
  ["memory.record-style", "memory"],
  ["assets.search-assets", "search"],
]);
/** What a remembered style field would change, so a run cannot leave a decision for later runs that
 * its own level does not allow. A field that is not here describes no change of its own. */
const MEMORY_FIELDS: Readonly<Record<string, ToolCategory>> = freeze({
  captionStyle: "caption",
  musicGainDb: "audio",
  fonts: "typography",
  aspectRatio: "framing",
  zoomIntensity: "motion_graphics",
});
/** The asset source that each category of the asset registry is. */
const ASSET_SOURCES: Readonly<Record<AssetSearchCategory, AssetSource>> = freeze({
  music: "library_music",
  sound_effect: "library_sound_effect",
  broll: "library_b_roll",
  icon: "library_image",
});

/** Null for anything that is not a level, so every question about it is answered with no. */
const policyOf = (level: unknown): CreativityPolicy | null =>
  typeof level === "string" && Object.hasOwn(CREATIVITY_POLICY, level)
    ? CREATIVITY_POLICY[level as CreativityLevel]
    : null;
export const isCreativityLevel = (value: unknown): value is CreativityLevel =>
  policyOf(value) !== null;
export function levelAllowsTool(level: CreativityLevel, toolName: string): boolean {
  const category = TOOL_CATEGORIES.get(toolName);
  return category !== undefined && policyOf(level)?.tools.includes(category) === true;
}
/** For the components of the registry (US-401). The tools ask it for the categories of a call. */
export const levelAllowsComponent = (level: CreativityLevel, category: ComponentCategory) =>
  policyOf(level)?.components.includes(category) === true;
/** For the assets of the registry. The asset search asks it for the category of a call. */
export const levelAllowsAssetSource = (level: CreativityLevel, source: AssetSource) =>
  policyOf(level)?.assetSources.includes(source) === true;
/** The refusal has its own code, so the log and the audit name the reason. A tool without a category
 * is not a question of the level and keeps the general code. */
export function requireToolForLevel(level: CreativityLevel, toolName: string): void {
  if (!levelAllowsTool(level, toolName))
    throw new ToolError(TOOL_CATEGORIES.has(toolName) ? "creativity_denied" : "denied");
}
/** The same question for the arguments of a tool that covers several categories (US-409), several
 * asset sources (US-412) or several component categories (US-401), or that can do more or less of
 * the same (US-413). */
export function requireInputForLevel(
  level: CreativityLevel,
  toolName: string,
  input: unknown,
): void {
  const category = TOOL_CATEGORIES.get(toolName),
    value = input as Record<string, unknown>;
  if (category === "search") {
    if (!levelAllowsAssetSource(level, ASSET_SOURCES[value.category as AssetSearchCategory]))
      throw new ToolError("creativity_denied");
    return;
  }
  if (category === "b_roll") {
    // Only the most creative level may hide the speaker for a third of the video.
    if (
      !levelAllowsAssetSource(level, "library_b_roll") ||
      (value.density !== "light" && level !== "creative")
    )
      throw new ToolError("creativity_denied");
    return;
  }
  const components =
    toolName === "components.list-components"
      ? (value.categories as readonly ComponentCategory[])
      : toolName === "editing.add-component"
        ? [value.category as ComponentCategory]
        : [];
  if (components.some((component) => !levelAllowsComponent(level, component)))
    throw new ToolError("creativity_denied");
  if (category !== "memory") return;
  const policy = policyOf(level);
  const refused = Object.entries(MEMORY_FIELDS).some(([field, category]) => {
    const decided = value[field];
    // `fonts` is a required list, and an empty one decides nothing.
    return (
      decided !== undefined &&
      !(Array.isArray(decided) && decided.length === 0) &&
      !policy?.tools.includes(category)
    );
  });
  if (
    refused ||
    (value.transitionStyle === "dissolve" && !levelAllowsComponent(level, "transition"))
  )
    throw new ToolError("creativity_denied");
}
