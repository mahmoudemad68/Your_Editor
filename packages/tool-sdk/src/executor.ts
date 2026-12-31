import {
  applyCommand,
  isDefaultFont,
  parseCommand,
  uuidV7,
  type Timeline,
  type EditCommand,
} from "@editagent/domain";
import { randomBytes } from "node:crypto";
import { createUuidV7, DomainError } from "@editagent/domain";
import {
  ToolRegistry,
  type OwnedToolRun,
  type RegisteredTool,
  type ToolContext,
  type ToolResult,
  type ToolPermission,
} from "./registry.js";
import {
  requireInputForLevel,
  requireToolForLevel,
  type CreativityLevel,
} from "./creativity-policy.js";
import { hasRememberedStyle, memoryDeviations, type MemoryDeviation } from "./memory-deviation.js";
import type { CreativeMemoryReader } from "./memory-store.js";
import {
  REVIEWED_TOOLS,
  argumentReferences,
  choosesLibraryBroll,
  choosesLibraryMusic,
  requireReviewedTool,
} from "./tool-surface.js";
import {
  ToolError,
  ToolInputError,
  contentHash,
  jsonValue,
  safeErrorCode,
  checkedId,
} from "./validation.js";

export interface ToolCall {
  readonly name: string;
  readonly version: string;
  readonly callerId: string;
  readonly projectId: string;
  readonly resource: ToolContext["resource"];
  readonly input: unknown;
}
/** What an authority is asked about. A font is never the subject of a call, only named by one.
 * Library music and B-roll are neither: only a tool that chooses them can propose them (US-414,
 * US-413). */
export interface AuthorityRequest extends Pick<ToolCall, "callerId" | "projectId"> {
  readonly resource:
    | ToolCall["resource"]
    | { readonly kind: "font" | "library_music" | "library_broll"; readonly id: string };
}
export interface ToolAuthority {
  authorize(call: AuthorityRequest, permissions: readonly ToolPermission[]): Promise<void>;
  timeline(projectId: string, timelineId: string): Promise<Timeline>;
}
/** Whose creativity level a call has (US-410). An agent run has the level of its durable record. A
 * call that a person makes belongs to no run, so its caller says `no_run`. There is no default: a
 * missing or unknown level is refused, because it cannot be told from an agent that lost its level. */
export type CallLevel = CreativityLevel | "no_run";
export type ExecutionOutcome =
  "running" | "succeeded" | "rejected" | "failed" | "cancelled" | "timed_out";
export type CleanupStatus = "not_required" | "succeeded" | "failed" | "unconfirmed";
/** `validation` is the declared charge for a confirmed input rejection, never a metered cost. */
export type CostBasis = "actual" | "validation" | "reserved" | "none";
export interface AuditSettlement {
  readonly finishedAtMs?: number;
  readonly cleanupStatus?: CleanupStatus;
  readonly costBasis?: CostBasis;
}
export interface ExecutionRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly callerId: string | null;
  readonly projectId: string | null;
  readonly toolName: string | null;
  readonly toolVersion: string | null;
  readonly inputHash: string | null;
  readonly startedAtMs: number;
  readonly finishedAtMs: number | null;
  readonly durationMs: number | null;
  readonly outcome: ExecutionOutcome;
  readonly code: string | null;
  readonly costMicros: number;
  readonly jobId: string | null;
  readonly cleanupStatus: CleanupStatus;
  readonly cleanupCode: "cleanup_unconfirmed" | null;
  readonly stopCode: "cancelled" | "timed_out" | null;
  readonly costBasis: CostBasis;
}
export interface ToolAuditRepository {
  /** Atomic unique admission: an existing id MUST reject before any effect. */
  begin(record: ExecutionRecord, admission?: AdmissionLease): Promise<void>;
  /** Atomic per-project lifetime limit including concurrent reservations; trusted deployment config, never call payload. */
  reserve(id: string, projectId: string, costMicros: number, ownerId?: string): Promise<void>;
  /** Durable proof that in-process work may have effects. MUST commit before the implementation
   * is called, and MUST reject once the owner, deadline, stop or terminal fence has closed. */
  markStarted(id: string, ownerId: string): Promise<void>;
  /** The caller's failure cost is a request: the repository releases a reservation only on
   * durable non-execution evidence, otherwise it keeps the reserved exposure. The returned
   * record is the durable decision. It differs from the request when another writer settled
   * first, or when an in-process success came after a persisted stop or the deadline. */
  finish(
    id: string,
    outcome: Exclude<ExecutionOutcome, "running">,
    code: string | null,
    costMicros: number,
    settlement?: AuditSettlement,
  ): Promise<ExecutionRecord>;
  attachJob(id: string, jobId: string, ownerId?: string): Promise<void>;
  recoverAdmissions(
    limit: number,
    executionId?: string,
    policies?: readonly AdmissionPolicy[],
  ): Promise<readonly ExecutionRecord[]>;
  noteCleanupFailure(id: string): Promise<void>;
  requestStop(id: string, code: "cancelled" | "timed_out"): Promise<void>;
  confirmCleanup(id: string, status: CleanupStatus): Promise<void>;
  pendingRemote(limit: number, executionId?: string): Promise<readonly ExecutionRecord[]>;
  get(id: string): Promise<ExecutionRecord | null>;
  list(projectId: string, limit: number): Promise<readonly ExecutionRecord[]>;
}
/** Non-renewable admission ownership lease: the logical execution deadline is its fence. */
export interface AdmissionLease {
  readonly ownerId: string;
  readonly deadlineAtMs: number;
  readonly mode: "remote" | "in-process" | "unknown";
}
export interface AdmissionPolicy {
  readonly name: string;
  readonly version: string;
  readonly timeoutMs: number;
  readonly mode: "remote" | "in-process";
}
export interface RemoteToolDispatcher {
  start(tool: RegisteredTool, input: unknown, context: ToolContext): Promise<OwnedToolRun>;
  reconcile(
    registry: ToolRegistry,
    limit: number,
    executionId?: string,
  ): Promise<readonly ExecutionRecord[]>;
}
export interface ToolExecution {
  readonly record: ExecutionRecord;
  readonly output: unknown;
  readonly commands: readonly EditCommand[];
  /** Where the call leaves the remembered style of the project (US-409). The call ran unchanged. */
  readonly warnings: readonly MemoryDeviation[];
}
/** The authority answers for every font, default ones too, because a project can leave any of them
 * out of the fonts the AI may use (US-408). */
export async function authorizeFont(
  authority: ToolAuthority,
  { callerId, projectId }: Pick<ToolCall, "callerId" | "projectId">,
  id: string,
): Promise<void> {
  try {
    if (!isDefaultFont(id)) uuidV7(id);
  } catch {
    throw new ToolError("denied");
  }
  await authority.authorize({ callerId, projectId, resource: { kind: "font", id } }, [
    "project.read",
  ]);
}
const idOrNull = (s: string): string | null => {
  try {
    return checkedId(s);
  } catch {
    return null;
  }
};
/** Public query boundary deliberately drops exception messages/causes, which may contain credentials. */
const queryError = (error: unknown) =>
  new ToolError(error instanceof ToolError ? safeErrorCode(error.code) : "audit_recovery_failed");
export class ToolExecutor {
  private active = 0;
  constructor(
    private readonly registry: ToolRegistry,
    private readonly authority: ToolAuthority,
    private readonly audit: ToolAuditRepository,
    private readonly remote?: RemoteToolDispatcher,
    private readonly maximumConcurrency = 4,
    private readonly onRecord?: (record: ExecutionRecord) => void | Promise<void>,
    /** Without it no call is compared with the remembered style. An agent composition passes it. */
    private readonly memory?: CreativeMemoryReader,
  ) {
    if (
      !Number.isSafeInteger(maximumConcurrency) ||
      maximumConcurrency < 1 ||
      maximumConcurrency > 32
    )
      throw new ToolError("invalid_concurrency");
  }
  /** A call of no agent run, under an identity of its own. Agent code may not name this method
   * (tests/architecture/agent-tool-surface.test.mjs). */
  async execute(call: ToolCall, signal?: AbortSignal): Promise<ToolExecution> {
    try {
      return await this.executeOwned(call, "no_run", signal);
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError("audit_recovery_failed");
    }
  }
  /** Trusted durable coordinators persist this identity BEFORE calling. The audit
   * primary key admits it once; a duplicate/unknown outcome never reruns a tool.
   * This identity is deliberately not part of the public ToolCall input contract.
   * The run guard passes the level of its run. */
  async executeWithIdentity(
    id: string,
    call: ToolCall,
    level: CallLevel,
    signal?: AbortSignal,
  ): Promise<ToolExecution> {
    try {
      checkedId(id);
      return await this.executeOwned(call, level, signal, id);
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError("audit_recovery_failed");
    }
  }
  private async executeOwned(
    call: ToolCall,
    level: CallLevel,
    signal?: AbortSignal,
    identity?: string,
  ): Promise<ToolExecution> {
    const id = identity ?? createUuidV7(Date.now(), randomBytes(10));
    let malformed = false;
    try {
      call = jsonValue(call) as ToolCall;
      if (!call || typeof call !== "object" || Array.isArray(call))
        throw new ToolError("invalid_call");
    } catch {
      malformed = true;
      call = {
        name: "",
        version: "",
        callerId: "",
        projectId: "",
        resource: { kind: "project", id: "" },
        input: null,
      };
    }
    let inputHash: string | null = null;
    try {
      if (!malformed) inputHash = contentHash(call.input);
    } catch {
      /* malformed inputs still receive a rejection record */
    }
    let registered: RegisteredTool | null = null;
    try {
      registered = this.registry.lookup(call.name, call.version);
    } catch {
      /* Unknown identifiers are not copied from caller text into the audit. */
    }
    const startedAtMs = Date.now();
    const ownerId = createUuidV7(startedAtMs, randomBytes(10));
    await this.audit.begin(
      {
        schemaVersion: 1,
        id,
        callerId: idOrNull(call.callerId),
        projectId: idOrNull(call.projectId),
        toolName: registered?.manifest.name ?? null,
        toolVersion: registered?.manifest.version ?? null,
        inputHash,
        startedAtMs,
        finishedAtMs: null,
        durationMs: null,
        outcome: "running",
        code: null,
        costMicros: 0,
        jobId: null,
        cleanupStatus: "not_required",
        cleanupCode: null,
        stopCode: null,
        costBasis: "none",
      },
      {
        ownerId,
        deadlineAtMs: startedAtMs + (registered?.manifest.timeoutMs ?? 2000),
        mode: registered?.binding.mode ?? "unknown",
      },
    );
    const controller = new AbortController();
    const abort = () => controller.abort(new ToolError("cancelled"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let run: OwnedToolRun | undefined;
    let inputDiagnostics: string | undefined;
    let cleanupStatus: CleanupStatus = "not_required";
    let cleanupAttempted = false;
    let reserved = 0,
      admitted = false,
      occupied = false;
    let closed: ExecutionRecord;
    try {
      if (malformed) throw new ToolError("invalid_call");
      if (Object.keys(call).sort().join() !== "callerId,input,name,projectId,resource,version")
        throw new ToolError("invalid_call");
      call = Object.freeze({
        ...call,
        resource: Object.freeze({ ...call.resource }),
        input: jsonValue(call.input),
      });
      checkedId(call.callerId);
      checkedId(call.projectId);
      checkedId(call.resource.id);
      if (
        !["project", "asset", "timeline"].includes(call.resource.kind) ||
        Object.keys(call.resource).sort().join() !== "id,kind"
      )
        throw new ToolError("denied");
      const tool = this.registry.lookup(call.name, call.version);
      requireReviewedTool(this.registry, tool);
      if (level !== "no_run") requireToolForLevel(level, tool.manifest.name);
      timeout = setTimeout(
        () => controller.abort(new ToolError("timed_out")),
        Math.max(0, startedAtMs + tool.manifest.timeoutMs - Date.now()),
      );
      await withAbort(this.recover(), controller.signal);
      await withAbort(this.authority.authorize(call, tool.manifest.permissions), controller.signal);
      if (controller.signal.aborted) throw controller.signal.reason;
      let input: unknown;
      try {
        input = this.registry.validate(tool, "input", call.input);
      } catch (error) {
        if (error instanceof ToolError && error.code === "invalid_input")
          inputDiagnostics = error.message;
        throw error;
      }
      if (level !== "no_run") requireInputForLevel(level, tool.manifest.name, input);
      await withAbort(this.authorizeReferences(tool, call, input), controller.signal);
      const warnings = await withAbort(
        this.deviations(tool.manifest.name, call.projectId, input),
        controller.signal,
      );
      if (controller.signal.aborted) throw controller.signal.reason;
      if (this.active >= this.maximumConcurrency) throw new ToolError("capacity_exceeded");
      this.active++;
      occupied = true;
      await this.audit.reserve(id, call.projectId, tool.manifest.maximumCostMicros, ownerId);
      reserved = tool.manifest.maximumCostMicros;
      if (controller.signal.aborted) throw controller.signal.reason;
      admitted = true;
      const context: ToolContext = {
        executionId: id,
        admissionOwnerId: ownerId,
        callerId: call.callerId,
        projectId: call.projectId,
        resource: Object.freeze({ ...call.resource }),
        signal: controller.signal,
        progress: async () => undefined,
      };
      if (tool.binding.mode === "in-process") {
        await withAbort(this.audit.markStarted(id, ownerId), controller.signal);
        run = tool.binding.tool.start(input, context);
      } else run = await this.remoteStart(tool, input, context);
      const result = await awaitOwned(run, controller.signal);
      if (controller.signal.aborted) throw controller.signal.reason;
      const output = this.registry.validate(tool, "output", result.output);
      if (
        !Number.isSafeInteger(result.costMicros) ||
        result.costMicros < 0 ||
        result.costMicros > reserved
      )
        throw new ToolError("invalid_cost");
      // Reauthorize before exposing results; proposals never commit a Timeline or overwrite media.
      await withAbort(this.authority.authorize(call, tool.manifest.permissions), controller.signal);
      const commands = await withAbort(
        validateCommands(tool, output, call, this.authority),
        controller.signal,
      );
      if (controller.signal.aborted) throw controller.signal.reason;
      cleanupAttempted = true;
      cleanupStatus = await cleanupOwned(run);
      if (cleanupStatus === "failed") throw new ToolError("cleanup_unconfirmed");
      if (controller.signal.aborted) throw controller.signal.reason;
      const record = await this.audit.finish(id, "succeeded", null, result.costMicros, {
        cleanupStatus,
        costBasis: "actual",
      });
      this.emit(record);
      if (record.outcome === "succeeded") return { record, output, commands, warnings };
      closed = record;
    } catch (error) {
      const code = controller.signal.aborted
        ? (controller.signal.reason as ToolError).code
        : error instanceof ToolError
          ? error.code
          : "execution_failed";
      // Persist stop intent before cancellation: a crash cannot turn timeout into ordinary cancellation.
      if (code === "cancelled" || code === "timed_out") await this.audit.requestStop(id, code);
      if (run && !cleanupAttempted) cleanupStatus = await cleanupOwned(run);
      const sanitized = safeErrorCode(code);
      // A tool can refuse a field for what it read after the admission, such as the timeline.
      if (error instanceof ToolInputError) inputDiagnostics = error.message;
      const outcome =
        code === "cancelled"
          ? "cancelled"
          : code === "timed_out"
            ? "timed_out"
            : admitted
              ? "failed"
              : "rejected";
      const record = await this.audit.finish(id, outcome, sanitized, reserved, {
        cleanupStatus,
        costBasis: reserved ? "reserved" : "none",
      });
      this.emit(record);
      // Another writer may have settled first. Its durable code is the one to report.
      const durable = record.code ?? sanitized;
      throw new ToolError(
        durable,
        `Tool execution ${id}: ${durable}` +
          (durable === "invalid_input" && inputDiagnostics ? `; ${inputDiagnostics}` : ""),
      );
    } finally {
      if (occupied) this.active--;
      if (timeout) clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    }
    // The audit is already terminal and cleanup is done. An abort that arrived while the write
    // waited cannot replace the durable decision, so this stays outside the abort handler.
    const code = closed.code ?? "execution_failed";
    throw new ToolError(code, `Tool execution ${id}: ${code}`);
  }
  /** Refuses an asset of another project or a font the AI may not use before anything is reserved,
   * started or queued. The argument paths come from the reviewed list. Only an exempt test registry
   * can bring a tool outside it this far. */
  private async authorizeReferences(
    tool: RegisteredTool,
    call: ToolCall,
    input: unknown,
  ): Promise<void> {
    if (!REVIEWED_TOOLS.has(`${tool.manifest.name}@${tool.manifest.version}`)) return;
    const { asset, font } = argumentReferences(tool, input);
    for (const id of font) await authorizeFont(this.authority, call, id);
    for (const id of asset)
      await this.authority.authorize(
        {
          callerId: call.callerId,
          projectId: call.projectId,
          resource: { kind: "asset", id },
        },
        ["project.read", "asset.read"],
      );
  }
  private async deviations(
    toolName: string,
    projectId: string,
    input: unknown,
  ): Promise<readonly MemoryDeviation[]> {
    if (!this.memory || !hasRememberedStyle(toolName)) return [];
    const remembered = await this.memory.read(projectId);
    return remembered ? memoryDeviations(remembered.memory, toolName, input) : [];
  }
  private emit(record: ExecutionRecord): void {
    try {
      void Promise.resolve(this.onRecord?.(record)).catch(() => undefined);
    } catch {
      /* Observational sink cannot alter persisted execution state. */
    }
  }
  private admissionPolicies(): readonly AdmissionPolicy[] {
    return this.registry.discover().map((m) => ({
      name: m.name,
      version: m.version,
      timeoutMs: m.timeoutMs,
      mode: this.registry.lookup(m.name, m.version).binding.mode,
    }));
  }
  private remoteStart(t: RegisteredTool, i: unknown, c: ToolContext): Promise<OwnedToolRun> {
    if (!this.remote) throw new ToolError("remote_unavailable");
    return this.remote.start(t, i, c);
  }
  /** Startup/new admissions and authorized audit reads reconcile durable terminal remote jobs. */
  async recover(limit = 100): Promise<readonly ExecutionRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw new ToolError("invalid_query");
    try {
      const admissions = await this.audit.recoverAdmissions(
        limit,
        undefined,
        this.admissionPolicies(),
      );
      return [...admissions, ...((await this.remote?.reconcile(this.registry, limit)) ?? [])];
    } catch {
      throw new ToolError("audit_recovery_failed");
    }
  }
  /** Historical ownership never substitutes for current project read authority. */
  async record(callerId: string, executionId: string): Promise<ExecutionRecord | null> {
    try {
      return await this.readRecord(callerId, executionId);
    } catch (error) {
      throw queryError(error);
    }
  }
  private async readRecord(callerId: string, executionId: string): Promise<ExecutionRecord | null> {
    checkedId(callerId);
    checkedId(executionId);
    const record = await this.audit.get(executionId);
    if (!record) return null;
    if (!record.projectId) throw new ToolError("denied");
    await this.readAuthority(callerId, record.projectId);
    await this.audit.recoverAdmissions(1, record.id, this.admissionPolicies());
    if (this.remote) {
      try {
        await this.remote.reconcile(this.registry, 1, record.id);
      } catch {
        throw new ToolError("audit_recovery_failed");
      }
    }
    await this.readAuthority(callerId, record.projectId);
    return this.audit.get(record.id);
  }
  async records(
    callerId: string,
    projectId: string,
    limit = 50,
  ): Promise<readonly ExecutionRecord[]> {
    try {
      checkedId(callerId);
      checkedId(projectId);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw new ToolError("invalid_query");
      await this.readAuthority(callerId, projectId);
      await this.recover();
      await this.readAuthority(callerId, projectId);
      return await this.audit.list(projectId, limit);
    } catch (error) {
      throw queryError(error);
    }
  }
  private async readAuthority(callerId: string, projectId: string): Promise<void> {
    try {
      await this.authority.authorize(
        { callerId, projectId, resource: { kind: "project", id: projectId } },
        ["project.read"],
      );
    } catch {
      throw new ToolError("denied");
    }
  }
}
export async function validateCommands(
  tool: RegisteredTool,
  output: unknown,
  call: Pick<ToolCall, "callerId" | "projectId" | "resource">,
  authority: ToolAuthority,
): Promise<readonly EditCommand[]> {
  if (!tool.manifest.mutating) return [];
  if (call.resource.kind !== "timeline") throw new ToolError("invalid_subject");
  const value = jsonValue(output) as Record<string, unknown>;
  if (!Array.isArray(value.commands) || value.commands.length === 0 || value.commands.length > 100)
    throw new ToolError("invalid_commands");
  let timeline = await authority.timeline(call.projectId, call.resource.id);
  if (timeline.projectId !== call.projectId || timeline.id !== call.resource.id)
    throw new ToolError("invalid_subject");
  const commands: EditCommand[] = [];
  const ids = new Set<string>();
  for (const raw of value.commands) {
    const command = parseCommand(raw);
    if (command.timelineId !== timeline.id || ids.has(command.id))
      throw new ToolError("invalid_commands");
    if (command.type === "InsertClip" && command.payload.clip.sourceId) {
      await authority.authorize(
        {
          callerId: call.callerId,
          projectId: call.projectId,
          resource: { kind: "asset", id: command.payload.clip.sourceId },
        },
        ["project.read", "asset.read"],
      );
    }
    if (command.type === "AddTimedCaption") {
      if (command.payload.caption.createdBy !== call.callerId) throw new ToolError("denied");
      await authority.authorize(
        { ...call, resource: { kind: "asset", id: command.payload.caption.assetId } },
        ["project.read", "asset.read", "analysis.read"],
      );
    }
    if (command.type === "AddMusic" || command.type === "SetAudioMix") {
      const { mix } = command.payload,
        read = ["project.read", "asset.read"] as const;
      if (command.type === "AddMusic")
        await authority.authorize(
          {
            ...call,
            resource: {
              kind: choosesLibraryMusic(tool) ? "library_music" : "asset",
              id: command.payload.source.id,
            },
          },
          read,
        );
      for (const { assetId } of mix.music?.ducking?.speech ?? [])
        await authority.authorize({ ...call, resource: { kind: "asset", id: assetId } }, [
          ...read,
          "analysis.read",
        ]);
    }
    if (command.type === "AddBroll")
      for (const { id } of command.payload.sources)
        await authority.authorize(
          {
            ...call,
            resource: { kind: choosesLibraryBroll(tool) ? "library_broll" : "asset", id },
          },
          ["project.read", "asset.read"],
        );
    if (command.type === "SetFontRole")
      await authorizeFont(authority, call, command.payload.fontId);
    if (command.type === "AddZoom") {
      const clips = timeline.tracks.flatMap((t) => t.clips),
        source = clips.find((c) => c.id === command.payload.clipId)?.sourceId;
      if (!source) throw new ToolError("invalid_commands");
      await authority.authorize({ ...call, resource: { kind: "asset", id: source } }, [
        "project.read",
        "asset.read",
      ]);
    }
    if (command.type === "ReframeTimeline") {
      // It changes every picture clip, so an asset that lost access during the run blocks it.
      const pictures = timeline.tracks.filter((t) => t.kind === "video" || t.kind === "overlay");
      for (const asset of new Set(pictures.flatMap((t) => t.clips.map((c) => c.sourceId!))))
        await authority.authorize({ ...call, resource: { kind: "asset", id: asset } }, [
          "project.read",
          "asset.read",
        ]);
    }
    if (
      command.type === "UpdateCaptionStyle" &&
      !timeline.captionsV1.some(
        (c) => c.id === command.payload.captionId && c.createdBy === call.callerId,
      )
    )
      throw new ToolError("denied");
    ids.add(command.id);
    try {
      timeline = applyCommand(timeline, command).timeline;
    } catch (error) {
      // A typed domain rejection is a known invalid proposal, including when
      // the current Timeline advanced after the tool read its basis. Preserve
      // that classification so the caller can fence its expected snapshot.
      // Unexpected failures retain execution_failed; never infer conflicts
      // from private exception messages or merely from a concurrent write.
      if (error instanceof DomainError) throw new ToolError("invalid_commands");
      throw error;
    }
    commands.push(command);
  }
  return Object.freeze(commands);
}
export async function awaitOwned(run: OwnedToolRun, signal: AbortSignal): Promise<ToolResult> {
  let rejectAbort: (reason: unknown) => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => rejectAbort(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal.aborted) onAbort();
    return await Promise.race([run.result, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let rejectAbort: (reason: unknown) => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const abort = () => rejectAbort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) abort();
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Cleanup cannot replace an execution error or escape audit settlement. Escalation is owned and bounded. */
export async function cleanupOwned(run: OwnedToolRun): Promise<"succeeded" | "failed"> {
  const bounded = async (action: () => Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(action),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ToolError("cleanup_unconfirmed")), 5000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  try {
    await bounded(() => run.cancel());
    return "succeeded";
  } catch {
    try {
      await bounded(() => (run.forceStop ? run.forceStop() : run.cancel()));
      return "succeeded";
    } catch {
      return "failed";
    }
  }
}
