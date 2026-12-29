import assert from "node:assert/strict";
import { test } from "node:test";
import { type JobEnvelope, type JobQueue, type JobRepository } from "@editagent/domain";
import { editingToolManifests } from "./editing-tools.js";
import { type ITool, type ToolManifest, ToolRegistry, type ToolResult } from "./registry.js";
import {
  QueueToolDispatcher,
  RemoteToolConsumer,
  type RemoteCall,
  type RemoteCallStore,
  type RemoteRejection,
} from "./remote.js";
import { type CleanupStatus, type ExecutionRecord } from "./executor.js";
import { MemoryAudit, authority, call, ids, manifest } from "./test-support.js";
import { UNREVIEWED_TEST_TOOLS } from "./unreviewed-tools.js";
import { ToolError, contentHash } from "./validation.js";

/** Consumer ordering only. SQL fences and settlement use real services in tests/integration. */
class MemoryCalls implements RemoteCallStore {
  status: CleanupStatus = "not_required";
  receipt: RemoteRejection | null = null;
  stored: ToolResult | null = null;
  readonly log: string[] = [];
  fenced = false;
  failReject = false;
  /** Committed by another delivery between this delivery's receipt lookup and its start marker. */
  overlapping: RemoteRejection | null = null;
  constructor(private value: RemoteCall) {}
  async put(value: RemoteCall): Promise<void> {
    this.value = value;
  }
  async get(): Promise<RemoteCall> {
    return this.value;
  }
  async result(): Promise<ToolResult | null> {
    return this.stored;
  }
  async cleanup(): Promise<CleanupStatus> {
    return this.status;
  }
  async noteCleanup(_id: string, status: CleanupStatus): Promise<void> {
    if (status === "unconfirmed") {
      this.receipt ??= this.overlapping;
      if (this.fenced || this.receipt) throw new ToolError("cancelled");
    }
    this.status = status;
    this.log.push(status);
  }
  async fence(): Promise<void> {}
  async claimPublications(): Promise<readonly never[]> {
    return [];
  }
  async acknowledgePublication(): Promise<void> {}
  async complete(_id: string, result: ToolResult): Promise<void> {
    this.stored = result;
  }
  async rejection(): Promise<RemoteRejection | null> {
    return this.receipt;
  }
  async reject(_id: string, rejection: RemoteRejection): Promise<void> {
    if (this.failReject) throw new Error("receipt unavailable");
    this.receipt = rejection;
    this.log.push("rejected");
  }
}
const executionId = ids.command;
async function setup(
  run: () => Promise<ToolResult>,
  options: {
    charge?: number;
    cancel?: () => Promise<void>;
    denied?: boolean;
    bound?: Partial<RemoteCall>;
    /** A registry as production creates it, with this tool. */
    production?: { manifest: ToolManifest; input: unknown };
  } = {},
) {
  const m =
    options.production?.manifest ??
    manifest(options.charge === undefined ? {} : { validationCostMicros: options.charge });
  const input = options.production ? options.production.input : call.input;
  const registry = options.production
    ? new ToolRegistry()
    : new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  registry.register(m, { mode: "remote", target: "media" });
  const { fingerprint } = registry.lookup(m.name, m.version);
  const calls = new MemoryCalls({
    executionId,
    callerId: call.callerId,
    projectId: call.projectId,
    resource: call.resource,
    name: m.name,
    version: m.version,
    fingerprint,
    input,
    inputHash: contentHash(input),
    queueName: "tools-media-v1",
    timeoutMs: m.timeoutMs,
    ...(m.validationCostMicros === undefined
      ? {}
      : { validationCostMicros: m.validationCostMicros }),
    ...options.bound,
  });
  const audit = new MemoryAudit();
  await audit.begin({
    schemaVersion: 1,
    id: executionId,
    callerId: call.callerId,
    projectId: call.projectId,
    toolName: m.name,
    toolVersion: m.version,
    inputHash: contentHash(input),
    startedAtMs: Date.now(),
    finishedAtMs: null,
    durationMs: null,
    outcome: "running",
    code: null,
    costMicros: 10,
    jobId: executionId,
    cleanupStatus: "not_required",
    cleanupCode: null,
    stopCode: null,
    costBasis: "reserved",
  });
  let effects = 0;
  const implementation: ITool = {
    start() {
      effects++;
      calls.log.push("start");
      return { result: run(), cancel: options.cancel ?? (async () => undefined) };
    },
  };
  const consumer = new RemoteToolConsumer(
    registry,
    options.denied
      ? {
          ...authority,
          authorize: async () => {
            throw new ToolError("denied");
          },
        }
      : authority,
    calls,
    audit,
    {
      isCancelRequested: async () => false,
      publishProgress: async () => undefined,
    } as unknown as JobQueue,
    new Map([[`${m.name}@${m.version}`, implementation]]),
    "media",
  );
  const envelope = {
    schemaVersion: 1,
    jobId: executionId,
    queueName: "tools-media-v1",
    jobType: "tool.execute.v1",
    idempotencyKey: "unused",
    payload: { schemaVersion: 1, executionId },
    subject: { kind: "project", id: call.projectId },
    timeoutMs: m.timeoutMs,
    maxAttempts: 3,
    attempt: 1,
  } as unknown as JobEnvelope;
  return {
    calls,
    audit,
    registry,
    tool: registry.lookup(m.name, m.version),
    effects: () => effects,
    handle: () => consumer.handle(envelope, new AbortController().signal),
  };
}
const refuse = () => Promise.reject(new ToolError("invalid_input", "private detail"));

test("revoked authority leaves no start marker and never calls the implementation", async () => {
  const s = await setup(async () => ({ output: call.input, costMicros: 1 }), { denied: true });
  await assert.rejects(s.handle(), { code: "denied" });
  assert.equal(s.effects(), 0);
  assert.equal(s.calls.status, "not_required");
  assert.deepEqual(s.calls.log, []);
});
test("US-319: a worker refuses a queued unreviewed tool before it starts or reads a result", async () => {
  const [crop] = editingToolManifests(10).filter((m) => m.name === "editing.crop-video");
  const input = { assetId: ids.command, x: 0, y: 0, width: 64, height: 64 };
  const properties = crop!.inputSchema.properties as Record<string, unknown>;
  const changed = {
    ...crop!,
    inputSchema: {
      ...crop!.inputSchema,
      properties: { ...properties, logoAssetId: properties.assetId },
    },
  };
  for (const production of [
    { manifest: manifest(), input: call.input },
    { manifest: { ...crop!, version: "1.1.0" }, input },
    { manifest: changed, input },
  ]) {
    const s = await setup(refuse, { production });
    s.calls.stored = { output: call.input, costMicros: 1 };
    await assert.rejects(s.handle(), { code: "denied" });
    assert.equal(s.effects(), 0);
    assert.deepEqual([s.calls.status, s.calls.log, s.calls.receipt], ["not_required", [], null]);
  }
  // Control: the reviewed tool of the same registry reaches its implementation.
  const s = await setup(refuse, { production: { manifest: crop!, input } });
  await assert.rejects(s.handle(), { code: "invalid_input" });
  assert.equal(s.effects(), 1);
});
test("a fenced start marker stops a stale worker before the implementation", async () => {
  const s = await setup(async () => ({ output: call.input, costMicros: 1 }));
  s.calls.fenced = true;
  await assert.rejects(s.handle(), { code: "cancelled" });
  assert.equal(s.effects(), 0);
});
test("input refused by the implementation is receipted after cleanup and reused on redelivery", async () => {
  const s = await setup(refuse, { charge: 3 });
  await assert.rejects(s.handle(), { code: "invalid_input", message: "invalid_input" });
  assert.deepEqual(s.calls.log, ["unconfirmed", "start", "succeeded", "rejected"]);
  assert.deepEqual(s.calls.receipt, { code: "invalid_input", costMicros: 3 });
  await assert.rejects(s.handle(), { code: "invalid_input" });
  assert.equal(s.effects(), 1);
});
test("no receipt without a declared charge, acknowledged cleanup or the tool's own refusal", async () => {
  const failing = async () => {
    throw new Error("cleanup");
  };
  for (const [run, options, code] of [
    [refuse, {}, "invalid_input"],
    [refuse, { charge: 3, cancel: failing }, "invalid_input"],
    [async () => ({ output: { text: 1 }, costMicros: 1 }), { charge: 3 }, "invalid_output"],
    [() => Promise.reject(new ToolError("denied")), { charge: 3 }, "denied"],
  ] as const) {
    const s = await setup(run, options);
    await assert.rejects(s.handle(), { code });
    assert.equal(s.calls.receipt, null);
  }
});
test("a failed receipt write does not replace the primary rejection", async () => {
  const s = await setup(refuse, { charge: 3 });
  s.calls.failReject = true;
  await assert.rejects(s.handle(), { code: "invalid_input" });
  assert.equal(s.calls.receipt, null);
});
test("a receipt committed after the lookup is returned instead of a second start", async () => {
  const s = await setup(async () => ({ output: call.input, costMicros: 1 }), { charge: 3 });
  s.calls.overlapping = { code: "invalid_input", costMicros: 3 };
  await assert.rejects(s.handle(), { code: "invalid_input" });
  assert.equal(s.effects(), 0);
  assert.equal(s.calls.stored, null);
  assert.deepEqual(s.calls.log, []);
  assert.deepEqual(s.calls.receipt, { code: "invalid_input", costMicros: 3 });
});
test("admission binds the charge, fingerprint, queue and timeout before the Job exists", async () => {
  for (const charge of [undefined, 3]) {
    const s = await setup(refuse, charge === undefined ? {} : { charge });
    const queued: { payload: unknown; queueName: string; timeoutMs: number }[] = [];
    let boundAtEnqueue: RemoteCall | undefined;
    const dispatcher = new QueueToolDispatcher(
      { findById: async () => null } as unknown as JobRepository,
      {
        enqueue: async (input) => {
          boundAtEnqueue = await s.calls.get();
          queued.push(input);
        },
        cancel: async () => undefined,
      },
      s.calls,
      s.audit,
    );
    const run = await dispatcher.start(s.tool, call.input, {
      executionId,
      callerId: call.callerId,
      projectId: call.projectId,
      resource: call.resource,
      signal: new AbortController().signal,
      progress: async () => undefined,
    });
    await assert.rejects(run.result, { code: "remote_missing" });
    const bound = await s.calls.get();
    assert.deepEqual(boundAtEnqueue, bound);
    assert.equal(bound.queueName, "tools-media-v1");
    assert.equal(bound.timeoutMs, s.tool.manifest.timeoutMs);
    assert.equal(queued[0]!.queueName, bound.queueName);
    assert.equal(queued[0]!.timeoutMs, bound.timeoutMs);
    assert.equal(bound.validationCostMicros, charge);
    assert.equal("validationCostMicros" in bound, charge !== undefined);
    assert.equal(bound.fingerprint, s.tool.fingerprint);
    // The terms are not queue payload: only the hash-bound private call carries it.
    assert.deepEqual(queued[0]!.payload, { schemaVersion: 1, executionId });
  }
});
test("a stop settles an attempt that turns Retrying after the first fence, without its queue", async () => {
  const s = await setup(refuse);
  // The worker still runs when the stop fences. The Job timeout then beats the tool's own deadline
  // error, so the attempt settles as Retrying. The paused queue never redelivers it.
  let status = "Running";
  let reads = 0; // since the first fence
  const fencedFrom: string[] = [];
  s.calls.fence = async () => {
    fencedFrom.push(status);
    // The same guard as the SQL fence: a Running attempt is never cancelled under its worker.
    if (status === "Queued" || status === "Retrying") status = "Cancelled";
  };
  const dispatcher = new QueueToolDispatcher(
    {
      findById: async () => {
        if (fencedFrom.length === 1 && ++reads === 2) {
          s.calls.status = "succeeded";
          status = "Retrying";
        }
        return { id: executionId, status };
      },
    } as unknown as JobRepository,
    { enqueue: async () => undefined, cancel: () => new Promise(() => undefined) },
    s.calls,
    s.audit,
  );
  const run = await dispatcher.start(s.tool, call.input, {
    executionId,
    callerId: call.callerId,
    projectId: call.projectId,
    resource: call.resource,
    signal: new AbortController().signal,
    progress: async () => undefined,
  });
  run.result.catch(() => undefined);
  const begin = performance.now();
  await run.cancel();
  // Without a second fence the stop polls for 5000ms and then reports cleanup_unconfirmed.
  assert.ok(performance.now() - begin < 1000);
  assert.equal(status, "Cancelled");
  assert.deepEqual(fencedFrom, ["Running", "Retrying"]);
});
type Setup = Awaited<ReturnType<typeof setup>>;
/** A fresh coordinator that finds this execution's terminal Job after the admitting one died. */
async function reconcile(
  s: Setup,
  registry: ToolRegistry,
  change: { job?: Record<string, unknown>; record?: Partial<ExecutionRecord> } = {},
): Promise<ExecutionRecord> {
  const record = { ...(await s.audit.get(executionId))!, ...change.record };
  class Pending extends MemoryAudit {
    override async pendingRemote(): Promise<readonly ExecutionRecord[]> {
      return [record];
    }
  }
  const audit = new Pending();
  await audit.begin(record);
  const job = {
    id: executionId,
    status: "Failed",
    failureReason: "invalid_input",
    jobType: "tool.execute.v1",
    queueName: "tools-media-v1",
    idempotencyKey: `tool:${executionId}:${s.tool.fingerprint}`,
    payload: { schemaVersion: 1, executionId },
    subject: { kind: "project", projectId: call.projectId },
    timeoutMs: s.tool.manifest.timeoutMs,
    updatedAt: 1n,
    ...change.job,
  };
  const [settled] = await new QueueToolDispatcher(
    { findById: async () => job } as unknown as JobRepository,
    { enqueue: async (_: unknown) => undefined, cancel: async () => undefined },
    s.calls,
    audit,
  ).reconcile(registry, 1);
  return settled!;
}
const registryOf = (change: Parameters<typeof manifest>[0], target: "media" | "ai" = "media") => {
  const registry = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  registry.register(manifest(change), { mode: "remote", target });
  return registry;
};
const assertKept = (record: ExecutionRecord, code: string) => {
  assert.equal(record.outcome, code === "timed_out" ? "timed_out" : "failed");
  assert.equal(record.code, code);
  assert.equal(record.costMicros, 10);
  assert.equal(record.costBasis, "reserved");
};
const rejected = async (bound: Partial<RemoteCall> = {}) => {
  const s = await setup(refuse, { charge: 3, bound });
  s.calls.receipt = { code: "invalid_input", costMicros: 3 };
  return s;
};

test("a policy change after admission cannot start or reuse the old execution", async () => {
  const admitted = await setup(refuse, { charge: 3 });
  for (const bound of [
    // The deployed manifest declares 5; the call was admitted at 3.
    { validationCostMicros: 3, fingerprint: admitted.tool.fingerprint },
    // A matching fingerprint cannot hide a different bound amount.
    { validationCostMicros: 3 },
  ]) {
    const s = await setup(refuse, { charge: 5, bound });
    s.calls.receipt = { code: "invalid_input", costMicros: 3 };
    await assert.rejects(s.handle(), { code: "remote_binding_mismatch" });
    assert.equal(s.effects(), 0);
    assert.deepEqual(s.calls.receipt, { code: "invalid_input", costMicros: 3 });
    // That retry ended the Job, so its receipt no longer explains the outcome.
    const job = { failureReason: "remote_binding_mismatch" };
    assertKept(await reconcile(s, s.registry, { job }), "remote_binding_mismatch");
  }
});
test("a terminal rejection keeps its outcome under every registry", async () => {
  // The repository prices it under the audit lock; see tests/integration.
  const s = await rejected();
  const settled = [];
  for (const registry of [
    s.registry,
    registryOf({ validationCostMicros: 5 }),
    registryOf({ validationCostMicros: 3, timeoutMs: 2000 }, "ai"),
    registryOf({
      validationCostMicros: 3,
      inputSchema: { type: "object", additionalProperties: false, required: [], properties: {} },
    }),
    new ToolRegistry(UNREVIEWED_TEST_TOOLS),
  ])
    settled.push(await reconcile(s, registry));
  for (const record of settled) {
    assert.equal(record.outcome, "failed");
    assert.equal(record.code, "invalid_input");
    assert.equal(record.finishedAtMs, 1);
    assert.deepEqual(record, settled[0]);
  }
  assert.equal(s.effects(), 0);
});
test("a terminal rejection must match every term bound at admission", async () => {
  for (const bound of [
    { executionId: ids.tool },
    { callerId: ids.viewer },
    { projectId: ids.tool },
    { name: "test.other" },
    { version: "2.0.0" },
    { fingerprint: "0".repeat(64) },
    { inputHash: "0".repeat(64) },
    { input: { text: "changed" } },
    { queueName: "tools-ai-v1" },
    { timeoutMs: 999 },
  ]) {
    const s = await rejected(bound);
    assertKept(await reconcile(s, s.registry), "remote_binding_mismatch");
  }
  const s = await rejected();
  for (const job of [
    { id: ids.tool },
    { jobType: "tool.other.v1" },
    { queueName: "tools-ai-v1" },
    { timeoutMs: 999 },
    { idempotencyKey: `tool:${executionId}:other` },
    { payload: { schemaVersion: 1, executionId: ids.tool } },
    { payload: { schemaVersion: 1, executionId, extra: 1 } },
    { subject: { kind: "project", projectId: ids.tool } },
  ])
    assertKept(await reconcile(s, s.registry, { job }), "remote_binding_mismatch");
});
test("terms missing from the call are not taken from the current registry", async () => {
  for (const term of ["queueName", "timeoutMs"] as const) {
    const s = await rejected();
    const { [term]: _missing, ...bound } = await s.calls.get();
    await s.calls.put(bound);
    assertKept(await reconcile(s, s.registry), "remote_binding_mismatch");
  }
});
test("only a matching receipt on a failed Job skips the current registry", async () => {
  const other = registryOf({ validationCostMicros: 5 });
  for (const [receipt, job] of [
    [null, {}],
    [{ code: "invalid_input", costMicros: 4 }, {}],
    [{ code: "invalid_input", costMicros: 3 }, { failureReason: "denied" }],
    [
      { code: "invalid_input", costMicros: 3 },
      { status: "Cancelled", failureReason: null },
    ],
  ] as const) {
    const s = await rejected();
    s.calls.receipt = receipt;
    assertKept(await reconcile(s, other, { job }), "remote_binding_mismatch");
  }
  const stored = await rejected();
  stored.calls.stored = { output: call.input, costMicros: 1 };
  assertKept(await reconcile(stored, other), "remote_binding_mismatch");
  // A persisted timeout still decides the outcome of a rejected execution.
  const stopped = await rejected();
  for (const registry of [stopped.registry, other])
    assertKept(
      await reconcile(stopped, registry, { record: { stopCode: "timed_out" } }),
      "timed_out",
    );
});
