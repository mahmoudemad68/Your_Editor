/** US-401: `components.list-components` says what the component registry has, and
 * `editing.add-component` proposes one instance of a component on the timeline. US-403:
 * `editing.add-transition` proposes one of the registered transitions on the join of two clips. */
import {
  AddComponent,
  AddTransition,
  COMPONENT_ASPECT_RATIOS,
  COMPONENT_CATEGORIES,
  COMPONENT_LIMITS,
  DomainError,
  TRANSITION_SOUNDS,
  applyCommand,
  componentAspectRatio,
  firstFrameFrom,
  maximumTransitionUs,
  transitionWindow,
  type ComponentCategory,
  type ComponentInstanceV1,
  type ComponentManifestV1,
  type EditCommand,
  type Timeline,
  type TransitionSound,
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
export const ADD_TRANSITION_TOOL = Object.freeze({
  name: "editing.add-transition",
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
      "List the visual components of some categories, with the JSON Schema of their props. editing.add-component places one, and editing.add-transition one of the category transition. Durations are in microseconds.",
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
/** A transition draws two clips, so it needs a join of them and no place of its own. */
const isTransition = ({ category }: ComponentManifestV1) => category === "transition";
const choices = (components: readonly ComponentManifestV1[]) => ({
  name: oneOf(components.map((component) => component.name)),
  version: oneOf(components.map((component) => component.version)),
});
export function addComponentToolManifest(catalog: ComponentCatalog): ToolManifest {
  const { name, version } = choices(catalog.list().filter((c) => !isTransition(c)));
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000701",
    ...ADD_COMPONENT_TOOL,
    description:
      "Propose one visual component above the video, in timeline microseconds. Take the category, name, version and props from components.list-components. The props have to match the propsSchema of the component. No render.",
    inputSchema: object({
      category: oneOf(COMPONENT_CATEGORIES.filter((category) => category !== "transition")),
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

export function addTransitionToolManifest(catalog: ComponentCatalog): ToolManifest {
  const { name, version } = choices(catalog.list().filter(isTransition)),
    sound = oneOf(TRANSITION_SOUNDS);
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000702",
    ...ADD_TRANSITION_TOOL,
    description:
      "Propose one transition on the cut between two clips that touch, with half of its duration on each side. It can last at most half of the shorter clip and replaces the transition that the cut has. Take the name, version and props from components.list-components, category transition. The sound crossfade blends the two clips around the cut, and dip fades it out and in again. No render.",
    inputSchema: object({
      fromClipId: id,
      toClipId: id,
      name,
      version,
      durationUs: timeUs,
      sound,
      props: data("The props of the transition, as its propsSchema describes them."),
    }),
    outputSchema: object({
      schemaVersion: { type: "integer", const: 1 },
      kind: literal("timeline-proposal"),
      basisSha256: hash,
      commands: list(
        object({
          schemaVersion: { type: "integer", const: 10 },
          id,
          timelineId: id,
          type: literal("AddTransition"),
          payload: object({
            transition: object({
              id,
              fromClipId: id,
              toClipId: id,
              kind: literal("component"),
              durationUs: timeUs,
              component: object({ name, version, props: data("The checked props.") }),
              sound,
            }),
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
interface ChosenComponent {
  readonly name: string;
  readonly version: string;
  readonly props: ComponentInstanceV1["props"];
}
interface AddComponentInput extends ChosenComponent {
  readonly category: ComponentCategory;
  readonly startUs: string;
  readonly endUs: string;
}
interface AddTransitionInput extends ChosenComponent {
  readonly fromClipId: string;
  readonly toClipId: string;
  readonly durationUs: string;
  readonly sound: TransitionSound;
}
const find = (catalog: ComponentCatalog, { name, version }: ChosenComponent) =>
  catalog.list().find((c) => c.name === name && c.version === version);
/** What the manifest of the component says about the length and the props of a call. */
function componentProblems(
  catalog: ComponentCatalog,
  component: ComponentManifestV1,
  length: bigint,
  lengthField: string,
  props: unknown,
) {
  const { minimumUs, maximumUs } = component.duration;
  return [
    ...(length < BigInt(minimumUs) || length > BigInt(maximumUs)
      ? [{ field: lengthField, rule: "duration" }]
      : []),
    ...catalog
      .check(component, props)
      .map(({ field, rule }) => ({ field: `/props${field === "/" ? "" : field}`, rule })),
  ];
}
/** The timeline of the call, if the component is made for its aspect ratio. */
async function timelineFor(
  component: ComponentManifestV1,
  authority: ToolAuthority,
  context: ToolContext,
  signal: AbortSignal,
): Promise<Timeline> {
  signal.throwIfAborted();
  if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
  const timeline = await withAbort(
    authority.timeline(context.projectId, context.resource.id),
    signal,
  );
  if (timeline.id !== context.resource.id || timeline.projectId !== context.projectId)
    throw new ToolError("denied");
  const ratio = componentAspectRatio(timeline.composition);
  if (!ratio || !component.aspectRatios.includes(ratio))
    throw new ToolError("component_aspect_unsupported");
  return timeline;
}
function proposal(timeline: Timeline, command: EditCommand, signal: AbortSignal) {
  applyCommand(timeline, command);
  signal.throwIfAborted();
  return {
    schemaVersion: 1,
    kind: "timeline-proposal",
    basisSha256: contentHash(timeline.toSnapshot()),
    commands: [command],
  };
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
  /** What the closed schema cannot say. The registry runs it wherever it checks an input, so a
   * wrong prop is refused before a call is admitted, and long before a render. */
  validateInput(value: unknown) {
    const input = value as AddComponentInput,
      component = find(this.catalog, input);
    if (!component) return [{ field: "/version", rule: "component" }];
    if (component.category !== input.category) return [{ field: "/category", rule: "component" }];
    const length = BigInt(input.endUs) - BigInt(input.startUs);
    return componentProblems(this.catalog, component, length, "/endUs", input.props);
  }
  start(input: unknown, context: ToolContext) {
    return owned(context, (signal) => this.propose(input as AddComponentInput, context, signal));
  }
  private async propose(input: AddComponentInput, context: ToolContext, signal: AbortSignal) {
    const { name, version, startUs, endUs, props } = input,
      component = find(this.catalog, input)!,
      timeline = await timelineFor(component, this.authority, context, signal);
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
    return proposal(timeline, command, signal);
  }
}
class AddTransitionTool implements ITool {
  constructor(
    private readonly authority: ToolAuthority,
    private readonly catalog: ComponentCatalog,
  ) {}
  validateInput(value: unknown) {
    const input = value as AddTransitionInput,
      component = find(this.catalog, input);
    // The names and the versions are separate choices, and a component can share one with it.
    if (!component || !isTransition(component)) return [{ field: "/version", rule: "component" }];
    const length = BigInt(input.durationUs);
    return componentProblems(this.catalog, component, length, "/durationUs", input.props);
  }
  start(input: unknown, context: ToolContext) {
    return owned(context, (signal) => this.propose(input as AddTransitionInput, context, signal));
  }
  private async propose(input: AddTransitionInput, context: ToolContext, signal: AbortSignal) {
    const { fromClipId, toClipId, name, version, durationUs, sound, props } = input,
      component = find(this.catalog, input)!,
      timeline = await timelineFor(component, this.authority, context, signal),
      // Only these have pictures of their own to join.
      clips = timeline.tracks
        .filter(({ kind }) => kind === "video" || kind === "overlay")
        .flatMap((track) => track.clips),
      from = clips.find((clip) => clip.id === fromClipId),
      to = clips.find((clip) => clip.id === toClipId);
    if (!from) throw new ToolInputError([{ field: "/fromClipId", rule: "clip" }]);
    if (!to) throw new ToolInputError([{ field: "/toClipId", rule: "clip" }]);
    if (from.trackId !== to.trackId || from.timelineEndUs !== to.timelineStartUs)
      throw new ToolInputError([{ field: "/toClipId", rule: "adjacent" }]);
    const length = BigInt(durationUs);
    if (length > maximumTransitionUs(from.durationUs, to.durationUs))
      throw new ToolInputError([{ field: "/durationUs", rule: "clip_length" }]);
    // Only the timeline has the frame rate. A window between two frames would show a plain cut.
    const { frameRate } = timeline.composition,
      { startUs, endUs } = transitionWindow(to.timelineStartUs, length);
    if (firstFrameFrom(startUs, frameRate) === firstFrameFrom(endUs, frameRate))
      throw new ToolInputError([{ field: "/durationUs", rule: "visible_frame" }]);
    const command = AddTransition(context.executionId, timeline.id, {
      transition: {
        id: fragmentId(context.executionId, "transition"),
        ...{ fromClipId, toClipId, kind: "component", durationUs },
        component: { name, version, props },
        sound,
      },
    });
    return proposal(timeline, command, signal);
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
  registry.register(addTransitionToolManifest(catalog), {
    mode: "in-process",
    tool: new AddTransitionTool(authority, catalog),
  });
  return registry;
}
