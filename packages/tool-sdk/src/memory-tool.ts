/** US-409: `memory.record-style` writes style decisions into the memory of the project. */
import {
  AUDIO_MIX_LIMITS,
  DomainError,
  EDITING_STYLES,
  FONT_ROLES,
  MAX_ZOOM_INTENSITY,
  MEMORY_COLORS,
  MIN_ZOOM_INTENSITY,
  PACINGS,
  REFRAME_ASPECTS,
  TRANSITION_STYLES,
  type CreativeMemoryChange,
  type FontRole,
} from "@editagent/domain";
import { captionStyleInputSchema } from "./caption-tools.js";
import type { CreativeMemoryStore } from "./memory-store.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, type JsonSchema } from "./validation.js";

export const MEMORY_TOOL = Object.freeze({ name: "memory.record-style", version: "1.0.0" });
const closed = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: "object", additionalProperties: false, properties, required }) as JsonSchema;
const oneOf = (values: readonly string[]) => ({
  type: "string",
  enum: [...values],
  maxLength: Math.max(...values.map((v) => v.length)),
});
const between = (minimum: number, maximum: number) => ({ type: "number", minimum, maximum });
const style = captionStyleInputSchema.properties as Record<string, JsonSchema>;

export function memoryToolManifest(): ToolManifest {
  const color = style.color;
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000500",
    ...MEMORY_TOOL,
    description:
      "Record style decisions for the whole project, so that later sections and runs repeat them. agent_decision fills only what the project does not remember yet. user_request replaces remembered values and is only for what the user asked for. Changes no timeline.",
    inputSchema: closed(
      {
        basis: oneOf(["agent_decision", "user_request"]),
        editingStyle: oneOf(EDITING_STYLES),
        pacing: oneOf(PACINGS),
        transitionStyle: oneOf(TRANSITION_STYLES),
        aspectRatio: oneOf(Object.keys(REFRAME_ASPECTS)),
        fonts: {
          type: "array",
          description: "One font for each role. Empty when no font was decided.",
          maxItems: FONT_ROLES.length,
          items: closed({
            role: oneOf(FONT_ROLES),
            fontId: {
              type: "string",
              description: "The ID of a font in the font list of the project context.",
              minLength: 1,
              maxLength: 36,
              pattern: "^[a-z0-9-]+$(?![\\s\\S])",
            },
          }),
        },
        captionStyle: closed({
          color,
          background: style.background,
          highlight: style.highlight,
          outline: style.outline,
          outlinePx: style.outlinePx,
          shadowPx: style.shadowPx,
          font: style.font,
          fontSize: style.fontSize,
        }),
        colors: {
          ...closed(Object.fromEntries(MEMORY_COLORS.map((name) => [name, color])), []),
          minProperties: 1,
        },
        zoomIntensity: between(MIN_ZOOM_INTENSITY, MAX_ZOOM_INTENSITY),
        musicGainDb: between(AUDIO_MIX_LIMITS.minGainDb, AUDIO_MIX_LIMITS.maxGainDb),
      },
      ["basis", "fonts"],
    ),
    outputSchema: closed({
      schemaVersion: { type: "integer", const: 1 },
      kind: { type: "string", const: "creative-memory", maxLength: 15 },
      revision: { type: "integer", minimum: 1, maximum: 2_147_483_647 },
      changed: { type: "boolean" },
    }),
    permissions: ["project.read", "memory.write"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    timeoutMs: 10000,
    // False because it proposes no timeline command. Its effect is one row of the memory.
    mutating: false,
    validationRules: [],
  };
}
interface MemoryInput extends Omit<CreativeMemoryChange, "fonts" | "userPreferences"> {
  readonly basis: "agent_decision" | "user_request";
  readonly fonts: readonly { readonly role: FontRole; readonly fontId: string }[];
}
class RecordStyleTool implements ITool {
  constructor(private readonly store: CreativeMemoryStore) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      stop = () => controller.abort();
    if (context.signal.aborted) stop();
    context.signal.addEventListener("abort", stop, { once: true });
    const result = this.record(input as MemoryInput, context, controller.signal)
      .catch((error) => {
        if (error instanceof DomainError) throw new ToolError("invalid_input");
        throw error;
      })
      .finally(() => context.signal.removeEventListener("abort", stop));
    // The write is one transaction, so its end is the end of the work.
    const cancel = async () => {
      stop();
      await result.catch(() => undefined);
    };
    return { result, cancel, forceStop: cancel };
  }
  private async record(
    { basis, fonts, ...change }: MemoryInput,
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    signal.throwIfAborted();
    if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
    if (
      new Set(fonts.map((f) => f.role)).size !== fonts.length ||
      (!fonts.length && !Object.keys(change).length)
    )
      throw new ToolError("invalid_input");
    const { revision, changed } = await this.store.record(
      {
        projectId: context.projectId,
        actorId: context.callerId,
        timelineId: context.resource.id,
        executionId: context.executionId,
        origin: basis,
        change: fonts.length
          ? { ...change, fonts: Object.fromEntries(fonts.map((f) => [f.role, f.fontId])) }
          : change,
      },
      signal,
    );
    return {
      costMicros: 0,
      output: { schemaVersion: 1, kind: "creative-memory", revision, changed },
    };
  }
}
export function registerMemoryTool(
  registry: ToolRegistry,
  store: CreativeMemoryStore,
): ToolRegistry {
  registry.register(memoryToolManifest(), {
    mode: "in-process",
    tool: new RecordStyleTool(store),
  });
  return registry;
}
