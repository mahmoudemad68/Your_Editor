import assert from "node:assert/strict";
import { test } from "node:test";
import { type JobEnvelope, type JobQueue } from "@editagent/domain";
import { type ITool, ToolRegistry, type ToolResult } from "./registry.js";
import {
  RemoteToolConsumer,
  type RemoteCall,
  type RemoteCallStore,
  type RemoteRejection,
} from "./remote.js";
import { type CleanupStatus } from "./executor.js";
import { MemoryAudit, authority, call, ids, manifest } from "./test-support.js";
import { ToolError, contentHash } from "./validation.js";

/** Consumer ordering only. SQL fences and settlement use real services in tests/integration. */
class MemoryCalls implements RemoteCallStore {
  status: CleanupStatus = "not_required";
  receipt: RemoteRejection | null = null;
  stored: ToolResult | null = null;
  readonly log: string[] = [];
  fenced = false;
  failReject = false;
  constructor(private readonly value: RemoteCall) {}
  async put(): Promise<void> {}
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
    if (status === "unconfirmed" && this.fenced) throw new ToolError("cancelled");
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
  options: { charge?: number; cancel?: () => Promise<void>; denied?: boolean } = {},
) {
  const m = manifest(options.charge === undefined ? {} : { validationCostMicros: options.charge });
  const registry = new ToolRegistry();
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
    input: call.input,
    inputHash: contentHash(call.input),
  });
  const audit = new MemoryAudit();
  await audit.begin({
    schemaVersion: 1,
    id: executionId,
    callerId: call.callerId,
    projectId: call.projectId,
    toolName: m.name,
    toolVersion: m.version,
    inputHash: contentHash(call.input),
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
