/** US-401: `components.list-components` says what the component registry has, and
 * `editing.add-component` proposes one instance of a component on the timeline. */
import {
  AddComponent,
  COMPONENT_ASPECT_RATIOS,
  COMPONENT_CATEGORIES,
  COMPONENT_LIMITS,
  DomainError,
  applyCommand,
  componentAspectRatio,
  firstFrameFrom,
  type ComponentCategory,
  type ComponentInstanceV1,
  type ComponentManifestV1,
  type Timeline,
} from "@editagent/domain";
import { fragmentId } from "./editing-tools.js";
import { withAbort, type ToolAuthority } from "./executor.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, ToolInputError, contentHash, type JsonSchema } from "./validation.js";

/** The component registry, as the tools need it. */
export interface ComponentCatalog {
  list(): readonly ComponentManifestV1[];
  /** The problems of props, by JSON pointer. It never repeats a value or a name of the caller. */
  check(
    component: { readonly name: string; readonly version: string },
    props: unknown,
  ): readonly { readonly field: string; readonly rule: string }[];
}
export const LIST_COMPONENTS_TOOL = Object.freeze({
  name: "components.list-components",
  version: "1.0.0",
});
export const ADD_COMPONENT_TOOL = Object.freeze({
  name: "editing.add-component",
  version: "1.0.0",
});
/** The most components that a list can hold. */
const MAX_COMPONENTS = 256;

const hex = (n: number) => "[0-9a-f]".repeat(n);
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: "^[0-9a-f]+$(?![\\s\\S])" };
const timeUs = {
  type: "string",
  minLength: 1,
  maxLength: 16,
  pattern: "^0$(?![\\s\\S])|^[1-9]$(?![\\s\\S])|^[1-9][0-9]+$(?![\\s\\S])",
};
const literal = (value: string) => ({ type: "string", const: value, maxLength: value.length });
const oneOf = (values: readonly string[]) => ({
  type: "string",
  enum: [...new Set(values)].sort(),
  maxLength: Math.max(...values.map((value) => value.length)),
});
const text = (maxLength: number) => ({ type: "string", maxLength });
const list = (items: unknown, maxItems: number, minItems = 0) => ({
  type: "array",
  minItems,
  maxItems,
  items,
});
const object = (properties: Record<string, unknown>): JsonSchema => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
/** Plain data that another schema describes. `compileSchema` allows it only with this bound. */
const data = (description: string) => ({
  type: "object",
  description,
  additionalProperties: true,
  maxProperties: COMPONENT_LIMITS.props,
});

export function listComponentsToolManifest(): ToolManifest {
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000700",
    ...LIST_COMPONENTS_TOOL,
    description:
      "List the visual components of some categories, with the JSON Schema of their props. editing.add-component places one. Durations are in microseconds.",
    inputSchema: object({
      categories: {
        ...list(oneOf(COMPONENT_CATEGORIES), COMPONENT_CATEGORIES.length, 1),
        uniqueItems: true,
      },
    }),
    outputSchema: object({
      schemaVersion: { type: "integer", const: 1 },
      kind: literal("component-list"),
      components: list(
        object({
          name: text(COMPONENT_LIMITS.nameLength),
          version: text(14),
          description: text(500),
          category: oneOf(COMPONENT_CATEGORIES),
          propsSchema: data("The closed JSON Schema of the props."),
          exampleProps: data("Props that the component accepts."),
          duration: object({ minimumUs: timeUs, maximumUs: timeUs, defaultUs: timeUs }),
          aspectRatios: list(oneOf(COMPONENT_ASPECT_RATIOS), COMPONENT_ASPECT_RATIOS.length, 1),
          tags: list(text(32), 16),
        }),
        MAX_COMPONENTS,
      ),
    }),
    permissions: ["project.read"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    timeoutMs: 10_000,
    mutating: false,
    validationRules: [],
  };
}
export function addComponentToolManifest(catalog: ComponentCatalog): ToolManifest {
  const components = catalog.list(),
    name = oneOf(components.map((component) => component.name)),
    version = oneOf(components.map((component) => component.version));
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000701",
    ...ADD_COMPONENT_TOOL,
    description:
      "Propose one visual component above the video, in timeline microseconds. Take the category, name, version and props from components.list-components. The props have to match the propsSchema of the component. No render.",
    inputSchema: object({
      category: oneOf(COMPONENT_CATEGORIES),
      name,
      version,
      startUs: timeUs,
      endUs: timeUs,
      props: data("The props of the component, as its propsSchema describes them."),
    }),
    outputSchema: object({
      schemaVersion: { type: "integer", const: 1 },
      kind: literal("timeline-proposal"),
      basisSha256: hash,
      commands: list(
        object({
          schemaVersion: { type: "integer", const: 8 },
          id,
          timelineId: id,
          type: literal("AddComponent"),
          payload: object({
            component: object({ id, name, version, props: data("The checked props.") }),
            clipId: id,
            trackId: id,
            startUs: timeUs,
            endUs: timeUs,
          }),
        }),
        1,
        1,
      ),
    }),
    permissions: ["project.read", "timeline.propose"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    timeoutMs: 10_000,
    mutating: true,
    validationRules: [],
  };
}

/** Runs work that ends by itself, and stops it with its caller. */
function owned(context: ToolContext, work: (signal: AbortSignal) => Promise<unknown>) {
  const controller = new AbortController(),
    abort = () => controller.abort(context.signal.reason);
  context.signal.addEventListener("abort", abort, { once: true });
  if (context.signal.aborted) abort();
  const result: Promise<ToolResult> = work(controller.signal)
    .then((output) => ({ costMicros: 0, output }))
    .catch((error) => {
      if (error instanceof DomainError) throw new ToolError("invalid_commands");
      throw error;
    })
    .finally(() => context.signal.removeEventListener("abort", abort));
  const cancel = async () => {
    controller.abort();
    await result.catch(() => undefined);
  };
  return { result, cancel, forceStop: cancel };
}
class ListComponentsTool implements ITool {
  constructor(private readonly catalog: ComponentCatalog) {}
  start(input: unknown, context: ToolContext) {
    const { categories } = input as { categories: readonly ComponentCategory[] };
    return owned(context, async (signal) => {
      signal.throwIfAborted();
      if (context.resource.kind !== "project") throw new ToolError("invalid_subject");
      return {
        schemaVersion: 1,
        kind: "component-list",
        components: this.catalog
          .list()
          .filter((component) => categories.includes(component.category))
          .map((component) => ({
            name: component.name,
            version: component.version,
            description: component.description,
            category: component.category,
            propsSchema: component.propsSchema,
            exampleProps: component.preview.props,
            duration: component.duration,
            aspectRatios: component.aspectRatios,
            tags: component.tags,
          })),
      };
    });
  }
}
interface AddComponentInput {
  readonly category: ComponentCategory;
  readonly name: string;
  readonly version: string;
  readonly startUs: string;
  readonly endUs: string;
  readonly props: ComponentInstanceV1["props"];
}
/** The highest free graphics track, or a new one above everything. */
function freeTrack(timeline: Timeline, startUs: bigint, endUs: bigint): string | undefined {
  return timeline.tracks
    .filter(
      (track) =>
        track.kind === "graphics" &&
        track.clips.every((clip) => {
          const start: bigint = clip.timelineStartUs,
            end = start + clip.outPoint - clip.inPoint;
          return end <= startUs || start >= endUs;
        }),
    )
    .at(-1)?.id;
}
class AddComponentTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly catalog: ComponentCatalog,
  ) {}
  private find({ name, version }: AddComponentInput): ComponentManifestV1 | undefined {
    return this.catalog.list().find((c) => c.name === name && c.version === version);
  }
  /** What the closed schema cannot say. The registry runs it wherever it checks an input, so a
   * wrong prop is refused before a call is admitted, and long before a render. */
  validateInput(value: unknown) {
    const input = value as AddComponentInput,
      component = this.find(input);
    if (!component) return [{ field: "/version", rule: "component" }];
    if (component.category !== input.category) return [{ field: "/category", rule: "component" }];
    const length = BigInt(input.endUs) - BigInt(input.startUs),
      { minimumUs, maximumUs } = component.duration;
    return [
      ...(length < BigInt(minimumUs) || length > BigInt(maximumUs)
        ? [{ field: "/endUs", rule: "duration" }]
        : []),
      ...this.catalog
        .check(component, input.props)
        .map(({ field, rule }) => ({ field: `/props${field === "/" ? "" : field}`, rule })),
    ];
  }
  start(input: unknown, context: ToolContext) {
    return owned(context, (signal) => this.propose(input as AddComponentInput, context, signal));
  }
  private async propose(input: AddComponentInput, context: ToolContext, signal: AbortSignal) {
    signal.throwIfAborted();
    if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
    const timeline = await withAbort(
      this.authority.timeline(context.projectId, context.resource.id),
      signal,
    );
    if (timeline.id !== context.resource.id || timeline.projectId !== context.projectId)
      throw new ToolError("denied");
    const { name, version, startUs, endUs, props } = input,
      ratio = componentAspectRatio(timeline.composition);
    if (!ratio || !this.find(input)!.aspectRatios.includes(ratio))
      throw new ToolError("component_aspect_unsupported");
    // Only the timeline has the frame rate. The render refuses a clip that shows no frame.
    const { frameRate } = timeline.composition;
    if (firstFrameFrom(BigInt(startUs), frameRate) === firstFrameFrom(BigInt(endUs), frameRate))
      throw new ToolInputError([{ field: "/endUs", rule: "visible_frame" }]);
    const command = AddComponent(context.executionId, timeline.id, {
      component: { id: fragmentId(context.executionId, "component"), name, version, props },
      clipId: fragmentId(context.executionId, "component-clip"),
      trackId:
        freeTrack(timeline, BigInt(startUs), BigInt(endUs)) ??
        fragmentId(context.executionId, "component-track"),
      startUs,
      endUs,
    });
    applyCommand(timeline, command);
    signal.throwIfAborted();
    return {
      schemaVersion: 1,
      kind: "timeline-proposal",
      basisSha256: contentHash(timeline.toSnapshot()),
      commands: [command],
    };
  }
}
export function registerComponentTools(
  registry: ToolRegistry,
  authority: ToolAuthority,
  catalog: ComponentCatalog,
): ToolRegistry {
  registry.register(listComponentsToolManifest(), {
    mode: "in-process",
    tool: new ListComponentsTool(catalog),
  });
  registry.register(addComponentToolManifest(catalog), {
    mode: "in-process",
    tool: new AddComponentTool(authority, catalog),
  });
  return registry;
}
