import {
  DomainError,
  FONT_ROLES,
  SetFontRole,
  applyCommand,
  type FontRole,
} from "@editagent/domain";
import { authorizeFont, withAbort, type ToolAuthority } from "./executor.js";
import type { ITool, ToolContext, ToolManifest, ToolRegistry, ToolResult } from "./registry.js";
import { ToolError, contentHash, type JsonSchema } from "./validation.js";

const hex = (n: number) => "[0-9a-f]".repeat(n);
const id = {
  type: "string",
  minLength: 36,
  maxLength: 36,
  pattern: `^${hex(8)}-${hex(4)}-7${hex(3)}-[89ab]${hex(3)}-${hex(12)}$`,
};
const font = {
  type: "string",
  // It names no font: a project can leave out any of them, also a default one.
  description: "The ID of a font in the font list of the project context.",
  minLength: 1,
  maxLength: 36,
  pattern: "^[a-z0-9-]+$(?![\\s\\S])",
};
const role = { type: "string", enum: [...FONT_ROLES], maxLength: 8 };
const hash = { type: "string", minLength: 64, maxLength: 64, pattern: "^[0-9a-f]+$(?![\\s\\S])" };
const literal = (value: string) => ({ type: "string", const: value, maxLength: value.length });
const version = (value: number) => ({ type: "integer", const: value });
const object = (properties: Record<string, unknown>): JsonSchema => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});

export function fontRoleToolManifest(): ToolManifest {
  return {
    schemaVersion: 1,
    id: "018fe277-6ec0-7000-8000-218222000103",
    name: "editing.set-font-role",
    version: "1.0.0",
    description:
      "Propose the font of one kind of text: captions, titles, keywords or metadata. Name a font of the project context by ID. Text that the font cannot draw uses a default font. No render.",
    inputSchema: object({ role, fontId: font }),
    outputSchema: object({
      schemaVersion: version(1),
      kind: literal("timeline-proposal"),
      basisSha256: hash,
      commands: {
        type: "array",
        minItems: 1,
        maxItems: 1,
        items: object({
          schemaVersion: version(6),
          id,
          timelineId: id,
          type: literal("SetFontRole"),
          payload: object({ role, fontId: font }),
        }),
      },
    }),
    permissions: ["project.read", "timeline.propose"],
    capabilities: ["editing"],
    estimatedCostMicros: 0,
    maximumCostMicros: 0,
    timeoutMs: 10000,
    mutating: true,
    validationRules: [],
  };
}
class FontRoleTool implements ITool {
  constructor(private readonly authority: ToolAuthority) {}
  start(input: unknown, context: ToolContext) {
    const controller = new AbortController(),
      abort = () => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const result = this.propose(
      input as { role: FontRole; fontId: string },
      context,
      controller.signal,
    )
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
  private async propose(
    { role, fontId }: { role: FontRole; fontId: string },
    context: ToolContext,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    signal.throwIfAborted();
    if (context.resource.kind !== "timeline") throw new ToolError("invalid_subject");
    await withAbort(authorizeFont(this.authority, context, fontId), signal);
    const timeline = await withAbort(
      this.authority.timeline(context.projectId, context.resource.id),
      signal,
    );
    if (timeline.id !== context.resource.id || timeline.projectId !== context.projectId)
      throw new ToolError("denied");
    const command = SetFontRole(context.executionId, timeline.id, { role, fontId });
    applyCommand(timeline, command);
    signal.throwIfAborted();
    return {
      costMicros: 0,
      output: {
        schemaVersion: 1,
        kind: "timeline-proposal",
        basisSha256: contentHash(timeline.toSnapshot()),
        commands: [command],
      },
    };
  }
}
export function registerFontTools(registry: ToolRegistry, authority: ToolAuthority): ToolRegistry {
  registry.register(fontRoleToolManifest(), {
    mode: "in-process",
    tool: new FontRoleTool(authority),
  });
  return registry;
}
