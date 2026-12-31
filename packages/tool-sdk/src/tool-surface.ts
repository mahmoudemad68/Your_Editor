import { COMPONENT_LIMITS } from "@editagent/domain";
import { MAX_ASSET_SEARCH_TEXT } from "./asset-search.js";
import { type RegisteredTool, type ToolPermission, type ToolRegistry } from "./registry.js";
import { UNREVIEWED_TEST_TOOLS } from "./unreviewed-tools.js";
import { ToolError, type JsonSchema } from "./validation.js";

/** What an argument is allowed to be. There is deliberately no kind for a path, a URL, a storage
 * key, a command, a list of bytes or text in general: a tool that needs one cannot pass this
 * review. `number` is a bounded integer or decimal. `font` is the ID of a registered font or the
 * name of a default one. `search_text` is a short text that is only compared with vectors
 * (US-412). It is not kept, shown, executed or given to a model that writes text.
 * `component_props` is data for one component of the registry (US-401). The schema leaves it open,
 * and the tool checks it against the closed props schema of that component. It can hold text that
 * the video then shows, but no path, URL or code that anything reads as such. */
export type ArgumentKind =
  | "asset"
  | "clip"
  | "caption"
  | "font"
  | "time_us"
  | "sha256"
  | "color"
  | "literal"
  | "number"
  | "search_text"
  | "component_props";
export interface ReviewedTool {
  readonly permissions: readonly ToolPermission[];
  readonly mutating: boolean;
  readonly mode: "in-process" | "remote";
  /** Every argument that holds a value, by path. `*` stands for an array index. */
  readonly arguments: Readonly<Record<string, ArgumentKind>>;
  /** True for a tool that changes every picture clip of its timeline without naming them. The run
   * guard then checks the source of each of those clips like a named asset. */
  readonly everyPictureClip?: true;
  /** True for a tool that chooses the music of its proposal from the shared library itself (US-414).
   * Only the music of such a tool may be an asset that is not one of the project. */
  readonly libraryMusic?: true;
  /** The same for the B-roll of a proposal (US-413). */
  readonly libraryBroll?: true;
}
const propose: readonly ToolPermission[] = ["project.read", "timeline.propose"];
const media: Pick<ReviewedTool, "permissions" | "mutating" | "mode"> = {
  permissions: ["project.read", "asset.read", "render.create"],
  mutating: false,
  mode: "remote",
};
const style: Readonly<Record<string, ArgumentKind>> = {
  "/style/color": "color",
  "/style/background": "color",
  "/style/highlight": "color",
  "/style/outline": "color",
  "/style/font": "literal",
  "/style/direction": "literal",
  "/style/preset": "literal",
  "/style/outlinePx": "number",
  "/style/shadowPx": "number",
  "/style/fontSize": "number",
  "/style/marginPermille": "number",
};
const size: Readonly<Record<string, ArgumentKind>> = { "/width": "number", "/height": "number" };
/** US-314: levels, fades and ducking of a mix. */
const mix: Readonly<Record<string, ArgumentKind>> = {
  "/voiceGainDb": "number",
  "/musicGainDb": "number",
  "/fadeInUs": "time_us",
  "/fadeOutUs": "time_us",
  "/separationDb": "number",
  "/attackUs": "time_us",
  "/releaseUs": "time_us",
  "/speech/*/assetId": "asset",
  "/speech/*/sourceSha256": "sha256",
  "/speech/*/analysisSha256": "sha256",
};
/** The same where the tool chooses the fades from the tempo of the music (US-414). */
const { "/fadeInUs": _in, "/fadeOutUs": _out, ...chosenMix } = mix;
/** The complete tool surface, by exact name and version. Registering a tool does not make it
 * executable: it needs a security-reviewed entry here first. See
 * docs/security/agent-security-model.md before adding one. */
export const REVIEWED_TOOLS: ReadonlyMap<string, ReviewedTool> = new Map<string, ReviewedTool>([
  [
    "editing.trim-video@1.0.0",
    {
      permissions: propose,
      mutating: true,
      mode: "in-process",
      arguments: { "/clipId": "clip", "/startUs": "time_us", "/endUs": "time_us" },
    },
  ],
  [
    "editing.split-video@1.0.0",
    {
      permissions: propose,
      mutating: true,
      mode: "in-process",
      arguments: { "/clipId": "clip", "/atUs": "time_us" },
    },
  ],
  [
    "editing.concat-clips@1.0.0",
    {
      ...media,
      arguments: {
        "/clips/*/assetId": "asset",
        "/clips/*/startUs": "time_us",
        "/clips/*/endUs": "time_us",
      },
    },
  ],
  [
    "editing.crop-video@1.0.0",
    { ...media, arguments: { "/assetId": "asset", "/x": "number", "/y": "number", ...size } },
  ],
  ["editing.resize-video@1.0.0", { ...media, arguments: { "/assetId": "asset", ...size } }],
  [
    "editing.change-speed@1.0.0",
    {
      ...media,
      arguments: { "/assetId": "asset", "/numerator": "number", "/denominator": "number" },
    },
  ],
  [
    "editing.normalize-audio@1.0.0",
    {
      ...media,
      arguments: {
        "/assetId": "asset",
        "/targetLufs": "number",
        "/truePeakDb": "number",
        "/loudnessRange": "number",
      },
    },
  ],
  [
    // US-309. The source label is a closed literal and the caller's claim, not evidence: an
    // automatic caller has to refuse silence itself while CP2 is NOT_MET.
    "editing.remove-ranges@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/clipId": "clip",
        "/ranges/*/startUs": "time_us",
        "/ranges/*/endUs": "time_us",
        "/ranges/*/source": "literal",
        "/paddingUs": "time_us",
        "/minimumClipUs": "time_us",
        "/sourceSha256": "sha256",
        "/analysisSha256": "sha256",
      },
    },
  ],
  [
    "editing.add-caption@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/assetId": "asset",
        "/sourceSha256": "sha256",
        "/analysisSha256": "sha256",
        ...style,
      },
    },
  ],
  [
    "editing.update-caption-style@1.0.0",
    {
      permissions: propose,
      mutating: true,
      mode: "in-process",
      arguments: { "/captionId": "caption", ...style },
    },
  ],
  [
    "editing.select-highlights@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/clipId": "clip",
        "/sourceSha256": "sha256",
        "/analysisSha256": "sha256",
        "/targetDurationUs": "time_us",
        "/maximumDurationUs": "time_us",
        "/maxUnits": "number",
        "/scores/*/unit": "number",
        "/scores/*/relevance": "number",
        "/scores/*/clarity": "number",
        "/scores/*/hook": "number",
      },
    },
  ],
  [
    "editing.reframe-video@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/aspectRatio": "literal",
        "/noSubject": "literal",
        "/subjects/*/assetId": "asset",
        "/subjects/*/sourceSha256": "sha256",
        "/subjects/*/trackSha256": "sha256",
      },
      everyPictureClip: true,
    },
  ],
  [
    "editing.add-music@2.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/assetId": "asset",
        "/sourceStartUs": "time_us",
        "/sourceEndUs": "time_us",
        "/startUs": "time_us",
        "/endUs": "time_us",
        "/fit": "literal",
        ...mix,
      },
    },
  ],
  [
    // US-414. The call names no music: the tool takes it from the licensed library.
    "editing.select-music@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/moods/*": "literal",
        "/minBpm": "number",
        "/maxBpm": "number",
        ...chosenMix,
      },
      libraryMusic: true,
    },
  ],
  [
    // US-413. The call names no footage, no text and no time: the tool takes the topics from the
    // stored transcript and the footage from the licensed library.
    "editing.insert-broll@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/density": "literal",
        "/sources/*/assetId": "asset",
        "/sources/*/sourceSha256": "sha256",
        "/sources/*/analysisSha256": "sha256",
      },
      libraryBroll: true,
    },
  ],
  [
    "editing.mix-audio@2.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: mix,
    },
  ],
  [
    // US-407. The guard and the executor check that the AI may use the font in the project.
    "editing.set-font-role@1.0.0",
    {
      permissions: propose,
      mutating: true,
      mode: "in-process",
      arguments: { "/role": "literal", "/fontId": "font" },
    },
  ],
  [
    "editing.add-zoom@1.0.0",
    {
      permissions: [...propose, "asset.read", "analysis.read"],
      mutating: true,
      mode: "in-process",
      arguments: {
        "/clipId": "clip",
        "/startUs": "time_us",
        "/endUs": "time_us",
        "/easeInUs": "time_us",
        "/easeOutUs": "time_us",
        "/easing": "literal",
        "/intensity": "number",
        "/subjects/*/assetId": "asset",
        "/subjects/*/sourceSha256": "sha256",
        "/subjects/*/trackSha256": "sha256",
        "/point/xPermille": "number",
        "/point/yPermille": "number",
      },
    },
  ],
  [
    // US-401. It reads the component registry of this repository and nothing of the project.
    "components.list-components@1.0.0",
    {
      permissions: ["project.read"],
      mutating: false,
      mode: "in-process",
      arguments: { "/categories/*": "literal" },
    },
  ],
  [
    // US-401. The name and the version are choices of the registry, so a call cannot name a
    // component that this repository does not have.
    "editing.add-component@1.0.0",
    {
      permissions: propose,
      mutating: true,
      mode: "in-process",
      arguments: {
        "/category": "literal",
        "/name": "literal",
        "/version": "literal",
        "/startUs": "time_us",
        "/endUs": "time_us",
        "/props": "component_props",
      },
    },
  ],
  [
    // US-403. It names two clips and a registered transition. The tool takes the place of the cut
    // from the timeline and refuses a length that the two clips do not have.
    "editing.add-transition@1.0.0",
    {
      permissions: propose,
      mutating: true,
      mode: "in-process",
      arguments: {
        "/fromClipId": "clip",
        "/toClipId": "clip",
        "/name": "literal",
        "/version": "literal",
        "/durationUs": "time_us",
        "/sound": "literal",
        "/props": "component_props",
      },
    },
  ],
  [
    // US-409. It writes the style memory of the project and proposes no edit. There is no text
    // argument: only a person writes the preferences. The basis is the caller's claim.
    "memory.record-style@1.0.0",
    {
      permissions: ["project.read", "memory.write"],
      mutating: false,
      mode: "in-process",
      arguments: {
        "/basis": "literal",
        "/editingStyle": "literal",
        "/pacing": "literal",
        "/transitionStyle": "literal",
        "/aspectRatio": "literal",
        "/fonts/*/role": "literal",
        "/fonts/*/fontId": "font",
        "/captionStyle/color": "color",
        "/captionStyle/background": "color",
        "/captionStyle/highlight": "color",
        "/captionStyle/outline": "color",
        "/captionStyle/outlinePx": "number",
        "/captionStyle/shadowPx": "number",
        "/captionStyle/font": "literal",
        "/captionStyle/fontSize": "number",
        "/colors/primary": "color",
        "/colors/accent": "color",
        "/colors/background": "color",
        "/zoomIntensity": "number",
        "/musicGainDb": "number",
      },
    },
  ],
  [
    // US-412. The only tool with a text argument. It reads the shared library and changes nothing,
    // and its output holds no text of an asset pack.
    "assets.search-assets@1.0.0",
    {
      permissions: ["project.read", "asset.read"],
      mutating: false,
      mode: "in-process",
      arguments: {
        "/query": "search_text",
        "/category": "literal",
        "/orientation": "literal",
        "/minDurationUs": "time_us",
        "/maxDurationUs": "time_us",
        "/licenses/*": "literal",
        "/limit": "number",
      },
    },
  ],
]);

const END = "$(?![\\s\\S])";
const hex = (n: number) => "[a-f0-9]".repeat(n);
const UUID = `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`;
/** A default name and a UUID both fit, a path, a URL and a family name do not. `authorizeFont`
 * then refuses everything that the AI may not use in the project. */
const FONT = `^[a-z0-9-]+${END}`;
const TIME = `^0${END}|^[1-9]${END}|^[1-9][0-9]+${END}`;
const COLOR = `^#${hex(6)}${END}`;
/** The declared kind has to be what the schema enforces, not only what the entry claims. */
function matchesKind(node: JsonSchema, kind: ArgumentKind): boolean {
  const pattern =
    typeof node.pattern === "string" ? node.pattern.replaceAll("[0-9a-f]", "[a-f0-9]") : null;
  const exactly = (length: number) => node.minLength === length && node.maxLength === length;
  switch (kind) {
    case "asset":
    case "clip":
    case "caption":
      return exactly(36) && pattern === UUID;
    case "font":
      return pattern === FONT && node.maxLength === 36;
    case "time_us":
      return pattern === TIME && (node.maxLength as number) <= 16;
    case "sha256":
      return exactly(64) && pattern === `^[a-f0-9]+${END}`;
    case "color":
      return exactly(7) && pattern === COLOR;
    case "literal":
      return (
        typeof node.const === "string" ||
        (Array.isArray(node.enum) && node.enum.every((v) => typeof v === "string"))
      );
    case "number":
      return (
        (node.type === "integer" || node.type === "number") &&
        typeof node.minimum === "number" &&
        typeof node.maximum === "number"
      );
    case "search_text":
      return (
        node.type === "string" &&
        node.minLength === 1 &&
        (node.maxLength as number) <= MAX_ASSET_SEARCH_TEXT
      );
    case "component_props":
      return isOpenData(node) && (node.maxProperties as number) <= COMPONENT_LIMITS.props;
  }
}
const isOpenData = (node: JsonSchema) =>
  node.type === "object" && node.additionalProperties !== false;
/** Every node that is not a closed object or an array, so no argument type is skipped. A path is
 * unambiguous only while no property name holds `/` or is `*`. A name like that can spell the path
 * of a reviewed argument and hide behind it, so it is collected and never reviewed. */
function schemaArguments(schema: JsonSchema) {
  const values = new Map<string, JsonSchema>();
  const ambiguous: string[] = [];
  const visit = (node: JsonSchema, path: string): void => {
    if ((node.type !== "object" && node.type !== "array") || isOpenData(node))
      values.set(path, node);
    for (const [name, child] of Object.entries(
      (node.properties ?? {}) as Record<string, JsonSchema>,
    )) {
      if (name === "*" || name.includes("/")) ambiguous.push(`${path}/${name}`);
      visit(child, `${path}/${name}`);
    }
    if (node.items) visit(node.items as JsonSchema, `${path}/*`);
  };
  visit(schema, "");
  return { values, ambiguous };
}
/** Reasons why a registered tool is outside the reviewed surface. Empty means reviewed. */
export function reviewTool(tool: RegisteredTool): readonly string[] {
  const m = tool.manifest,
    key = `${m.name}@${m.version}`,
    reviewed = REVIEWED_TOOLS.get(key);
  if (!reviewed) return [`${key}: not a reviewed tool`];
  const problems: string[] = [];
  if ([...m.permissions].sort().join() !== [...reviewed.permissions].sort().join())
    problems.push(`${key}: permissions differ from the review`);
  if (m.mutating !== reviewed.mutating || tool.binding.mode !== reviewed.mode)
    problems.push(`${key}: effect or binding differs from the review`);
  const { values: actual, ambiguous } = schemaArguments(m.inputSchema);
  for (const path of ambiguous) problems.push(`${key}: ${path} has an ambiguous property name`);
  for (const [path, node] of actual) {
    const kind = Object.hasOwn(reviewed.arguments, path) ? reviewed.arguments[path] : undefined;
    if (!kind) problems.push(`${key}: ${path} is an unreviewed argument`);
    else if (!matchesKind(node, kind)) problems.push(`${key}: ${path} is not a closed ${kind}`);
  }
  for (const path of Object.keys(reviewed.arguments))
    if (!actual.has(path)) problems.push(`${key}: ${path} is missing from the schema`);
  return problems;
}
export function reviewToolSurface(registry: ToolRegistry): readonly string[] {
  return registry.discover().flatMap((m) => reviewTool(registry.lookup(m.name, m.version)));
}
/** Execution check. Every place that is about to queue or start a tool calls it, so a tool that
 * reached a registry without a review, at start or later, is still refused. */
export function requireReviewedTool(registry: ToolRegistry, tool: RegisteredTool): void {
  if (registry.reviewExemption === UNREVIEWED_TEST_TOOLS) return;
  const problems = reviewTool(tool);
  if (problems.length) throw new ToolError("denied", problems.join("; "));
}
/** Composition-root check. A worker process refuses to start with an unreviewed tool. */
export function assertReviewedToolSurface(registry: ToolRegistry): void {
  const problems = reviewToolSurface(registry);
  if (problems.length) throw new ToolError("invalid_manifest", problems.join("; "));
}
/** Whether the review says that the tool changes clips that a call does not name. */
export const changesEveryPictureClip = (tool: RegisteredTool): boolean =>
  REVIEWED_TOOLS.get(`${tool.manifest.name}@${tool.manifest.version}`)?.everyPictureClip === true;
/** Whether the review says that the tool chooses library music. */
export const choosesLibraryMusic = (tool: RegisteredTool): boolean =>
  REVIEWED_TOOLS.get(`${tool.manifest.name}@${tool.manifest.version}`)?.libraryMusic === true;
/** Whether the review says that the tool chooses library B-roll. */
export const choosesLibraryBroll = (tool: RegisteredTool): boolean =>
  REVIEWED_TOOLS.get(`${tool.manifest.name}@${tool.manifest.version}`)?.libraryBroll === true;
/** Project resources named by a schema-validated input, found by reviewed path. */
export function argumentReferences(
  tool: RegisteredTool,
  input: unknown,
): Readonly<Record<"asset" | "clip" | "caption" | "font", readonly string[]>> {
  const found = {
    asset: new Set<string>(),
    clip: new Set<string>(),
    caption: new Set<string>(),
    font: new Set<string>(),
  };
  const collect = (value: unknown, path: readonly string[], kind: keyof typeof found): void => {
    const [head, ...rest] = path;
    if (head === undefined) {
      if (typeof value !== "string") throw new ToolError("denied");
      found[kind].add(value);
    } else if (head === "*") {
      if (!Array.isArray(value)) throw new ToolError("denied");
      for (const item of value) collect(item, rest, kind);
    } else collect((value as Record<string, unknown>)[head], rest, kind);
  };
  const reviewed = REVIEWED_TOOLS.get(`${tool.manifest.name}@${tool.manifest.version}`);
  if (!reviewed) throw new ToolError("denied");
  for (const [path, kind] of Object.entries(reviewed.arguments))
    if (kind === "asset" || kind === "clip" || kind === "caption" || kind === "font")
      collect(input, path.split("/").slice(1), kind);
  return {
    asset: [...found.asset],
    clip: [...found.clip],
    caption: [...found.caption],
    font: [...found.font],
  };
}
