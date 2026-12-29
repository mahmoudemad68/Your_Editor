import {
  isCreativityLevel,
  requireInputForLevel,
  requireToolForLevel,
  type CreativityLevel,
} from "./creativity-policy.js";
import {
  authorizeFont,
  withAbort,
  type ToolAuthority,
  type ToolCall,
  type ToolExecution,
  type ToolExecutor,
} from "./executor.js";
import { type RegisteredTool, type ToolPermission, type ToolRegistry } from "./registry.js";
import { argumentReferences, changesEveryPictureClip, reviewTool } from "./tool-surface.js";
import {
  ToolError,
  canonicalJson,
  checkedId,
  freeze,
  jsonValue,
  safeErrorCode,
} from "./validation.js";

/** The permission sets a run can hold, and the manifest permissions each one covers. */
export const RUN_PERMISSIONS = Object.freeze({
  "media.read": Object.freeze(["project.read", "asset.read", "analysis.read"] as const),
  "project.write": Object.freeze(["project.read", "timeline.propose"] as const),
  render: Object.freeze(["project.read", "asset.read", "render.create"] as const),
  // US-409. Apart from project.write, so a run that edits does not also decide the style of later runs.
  "memory.write": Object.freeze(["project.read", "memory.write"] as const),
});
export type RunPermission = keyof typeof RUN_PERMISSIONS;

/** Larger than any legitimate argument of a reviewed tool, far below the SDK's 1 MiB limit. */
export const MAX_RUN_ARGUMENT_BYTES = 16_384;

/** What one agent run may do. Built by trusted server code from the durable run record. No
 * field may come from a model reply, a transcript, a filename or a request body. */
export interface RunToolGrant {
  readonly runId: string;
  readonly callerId: string;
  readonly projectId: string;
  readonly timelineId: string;
  /** The level stored with the run at its creation. It is not a field of a call. */
  readonly creativity: CreativityLevel;
  readonly permissions: readonly RunPermission[];
  readonly tools: readonly { readonly name: string; readonly version: string }[];
  /** Assets of this project that this run may reference. Still checked live on every call. */
  readonly assetIds: readonly string[];
}
/** Safe to log: identities come from the grant and the registry, never from the call. */
export interface ToolRejection {
  readonly runId: string;
  readonly executionId: string | null;
  readonly callerId: string;
  readonly projectId: string;
  /** Null when the requested name is not registered. The requested text is not copied. */
  readonly toolName: string | null;
  readonly toolVersion: string | null;
  readonly code: string;
}
function checkedGrant(raw: RunToolGrant): RunToolGrant {
  const g = jsonValue(raw) as unknown as RunToolGrant;
  if (
    Object.keys(g).sort().join() !==
      "assetIds,callerId,creativity,permissions,projectId,runId,timelineId,tools" ||
    !isCreativityLevel(g.creativity) ||
    !Array.isArray(g.permissions) ||
    g.permissions.some((p) => !Object.hasOwn(RUN_PERMISSIONS, p)) ||
    !Array.isArray(g.tools) ||
    !Array.isArray(g.assetIds)
  )
    throw new ToolError("denied", "Invalid run grant");
  for (const id of [g.runId, g.callerId, g.projectId, g.timelineId, ...g.assetIds]) checkedId(id);
  return freeze(g);
}
/** Run-scoped authorization in front of a ToolExecutor. It narrows what the project authority
 * allows and never widens it: the executor still authorizes, validates and audits every call.
 * A rejected call does not reach the executor, so it writes nothing and queues nothing. */
export class RunToolGuard {
  readonly grant: RunToolGrant;
  private readonly covered: ReadonlySet<ToolPermission>;
  private readonly tools: ReadonlySet<string>;
  constructor(
    grant: RunToolGrant,
    private readonly registry: ToolRegistry,
    private readonly authority: ToolAuthority,
    private readonly executor: Pick<ToolExecutor, "executeWithIdentity">,
    private readonly onRejected?: (rejection: ToolRejection) => void,
  ) {
    this.grant = checkedGrant(grant);
    this.covered = new Set(this.grant.permissions.flatMap((p) => [...RUN_PERMISSIONS[p]]));
    for (const { name, version } of this.grant.tools) {
      const tool = registry.lookup(name, version),
        problems = reviewTool(tool);
      if (problems.length) throw new ToolError("denied", problems.join("; "));
      requireToolForLevel(this.grant.creativity, name);
      this.requireCovered(tool);
    }
    this.tools = new Set(this.grant.tools.map((t) => `${t.name}@${t.version}`));
  }
  /** For trusted orchestration steps that are not tool calls, such as the final render. */
  requirePermission(permission: RunPermission): void {
    if (this.grant.permissions.includes(permission)) return;
    this.report(null, null, "denied");
    throw new ToolError("denied");
  }
  /** Side-effect-free check, for callers that record an intent before they execute. */
  async authorize(call: ToolCall, signal?: AbortSignal): Promise<void> {
    await this.admit(call, null, signal);
  }
  /** Same identity contract as ToolExecutor. Always re-checks: an earlier authorize() result is
   * never trusted, and the executor receives the checked copy, not the caller's object. */
  async executeWithIdentity(
    id: string,
    call: ToolCall,
    signal?: AbortSignal,
  ): Promise<ToolExecution> {
    return this.executor.executeWithIdentity(
      id,
      await this.admit(call, id, signal),
      signal,
      this.grant.creativity,
    );
  }
  private async admit(
    raw: ToolCall,
    executionId: string | null,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ToolCall> {
    let tool: RegisteredTool | null = null;
    try {
      const call = checkedCall(raw);
      tool = this.registry.lookup(call.name, call.version);
      requireToolForLevel(this.grant.creativity, call.name);
      if (!this.tools.has(`${call.name}@${call.version}`)) throw new ToolError("denied");
      this.requireCovered(tool);
      this.requireIdentity(call);
      if (Buffer.byteLength(canonicalJson(call.input)) > MAX_RUN_ARGUMENT_BYTES)
        throw new ToolError("invalid_input", "input: exceeds the run argument limit");
      const input = this.registry.validate(tool, "input", call.input);
      requireInputForLevel(this.grant.creativity, call.name, input);
      await withAbort(this.authority.authorize(call, tool.manifest.permissions), signal);
      await this.requireReferences(tool, call, input, signal);
      signal.throwIfAborted();
      return call;
    } catch (error) {
      // Cancellation stops the call as well, but it is not a permission decision.
      if (error instanceof ToolError) this.report(executionId, tool, safeErrorCode(error.code));
      else if (!signal.aborted) this.report(executionId, tool, "authority_unavailable");
      // An unavailable authority is an infrastructure failure and stays one. It still denies.
      throw error;
    }
  }
  private requireCovered(tool: RegisteredTool): void {
    if (tool.manifest.permissions.some((p) => !this.covered.has(p))) throw new ToolError("denied");
  }
  private requireIdentity(call: ToolCall): void {
    const { kind, id } = call.resource,
      g = this.grant;
    if (
      call.callerId !== g.callerId ||
      call.projectId !== g.projectId ||
      !(kind === "project"
        ? id === g.projectId
        : kind === "timeline"
          ? id === g.timelineId
          : kind === "asset" && g.assetIds.includes(id))
    )
      throw new ToolError("denied");
  }
  /** Every asset the call names, directly or through a clip or caption, and every asset that an
   * unnamed change touches has to be in the run's allow-list and has to belong to the project now.
   * A font has to be one that the AI may use in the project. */
  private async requireReferences(
    tool: RegisteredTool,
    call: ToolCall,
    input: unknown,
    signal: AbortSignal,
  ): Promise<void> {
    const named = argumentReferences(tool, input),
      assets = new Set(named.asset),
      everyPicture = changesEveryPictureClip(tool);
    if (call.resource.kind === "asset") assets.add(call.resource.id);
    if (named.clip.length || named.caption.length || everyPicture) {
      if (call.resource.kind !== "timeline") throw new ToolError("denied");
      const timeline = await withAbort(
        this.authority.timeline(call.projectId, call.resource.id),
        signal,
      );
      if (timeline.projectId !== call.projectId || timeline.id !== call.resource.id)
        throw new ToolError("denied");
      const clips = timeline.tracks.flatMap((t) => t.clips);
      if (everyPicture)
        for (const clip of timeline.tracks
          .filter((t) => t.kind === "video" || t.kind === "overlay")
          .flatMap((t) => t.clips))
          if (clip.sourceId) assets.add(clip.sourceId);
      for (const id of named.clip) {
        const clip = clips.find((c) => c.id === id);
        if (!clip) throw new ToolError("denied");
        if (clip.sourceId) assets.add(clip.sourceId);
      }
      for (const id of named.caption) {
        const caption = timeline.captionsV1.find(
          (c) => c.id === id && c.createdBy === call.callerId,
        );
        if (!caption) throw new ToolError("denied");
        assets.add(caption.assetId);
      }
    }
    for (const id of named.font) await withAbort(authorizeFont(this.authority, call, id), signal);
    if (assets.size && !this.covered.has("asset.read")) throw new ToolError("denied");
    for (const id of assets) {
      if (!this.grant.assetIds.includes(id)) throw new ToolError("denied");
      await withAbort(
        this.authority.authorize(
          {
            callerId: call.callerId,
            projectId: call.projectId,
            resource: { kind: "asset", id },
          },
          ["project.read", "asset.read"],
        ),
        signal,
      );
    }
  }
  private report(executionId: string | null, tool: RegisteredTool | null, code: string): void {
    try {
      this.onRejected?.({
        runId: this.grant.runId,
        executionId,
        callerId: this.grant.callerId,
        projectId: this.grant.projectId,
        toolName: tool?.manifest.name ?? null,
        toolVersion: tool?.manifest.version ?? null,
        code,
      });
    } catch {
      /* A failing log sink cannot turn a rejection into an admission. */
    }
  }
}
/** A bounded, frozen, plain-data copy with exactly the ToolCall fields. */
function checkedCall(raw: ToolCall): ToolCall {
  let call: ToolCall;
  try {
    call = jsonValue(raw) as ToolCall;
  } catch (error) {
    // A hostile accessor or proxy can throw anything, including text that must not be exposed.
    throw error instanceof ToolError ? error : new ToolError("invalid_call");
  }
  if (
    !call ||
    typeof call !== "object" ||
    Array.isArray(call) ||
    Object.keys(call).sort().join() !== "callerId,input,name,projectId,resource,version" ||
    typeof call.name !== "string" ||
    typeof call.version !== "string" ||
    !call.resource ||
    typeof call.resource !== "object" ||
    Object.keys(call.resource).sort().join() !== "id,kind"
  )
    throw new ToolError("invalid_call");
  return freeze(call);
}
