import assert from "node:assert/strict";
import { test } from "node:test";
import { Timeline, parseCommand, replay } from "@editagent/domain";
import { editingToolManifests } from "./editing-tools.js";
import { ToolRegistry, type ITool, type ToolManifest } from "./registry.js";
import { ToolExecutor, type ExecutionRecord } from "./executor.js";
import { manifest, tool, ids, call, authority, MemoryAudit } from "./test-support.js";
import { UNREVIEWED_TEST_TOOLS } from "./unreviewed-tools.js";
import { ToolError } from "./validation.js";
const setup = (
  impl: ITool = tool((i) => ({ output: i, costMicros: 1 })),
  change: Parameters<typeof manifest>[0] = {},
  audit = new MemoryAudit(),
) => {
  const r = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  r.register(manifest(change), { mode: "in-process", tool: impl });
  return { executor: new ToolExecutor(r, authority, audit), audit };
};
test("durable caller identity admits once and never reexecutes a receipt", async () => {
  class UniqueAudit extends MemoryAudit {
    override async begin(record: Parameters<MemoryAudit["begin"]>[0]): Promise<void> {
      if (this.rows.has(record.id)) throw new Error("unique admission");
      await super.begin(record);
    }
  }
  let effects = 0;
  const audit = new UniqueAudit();
  const { executor } = setup(
    tool((i) => {
      effects++;
      return { output: i, costMicros: 1 };
    }),
    {},
    audit,
  );
  const attempts = await Promise.allSettled([
    executor.executeWithIdentity(ids.tool, call, "no_run"),
    executor.executeWithIdentity(ids.tool, call, "no_run"),
  ]);
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(effects, 1);
  await assert.rejects(executor.executeWithIdentity(ids.tool, call, "no_run"));
  assert.equal(effects, 1);
  await assert.rejects(executor.executeWithIdentity("not-an-id", call, "no_run"));
  assert.equal(audit.rows.size, 1);
});
test("valid execution and authorized durable-port query", async () => {
  const { executor, audit } = setup();
  const r = await executor.execute(call);
  assert.equal(r.record.outcome, "succeeded");
  assert.equal(r.record.costMicros, 1);
  assert.equal((await executor.record(ids.owner, r.record.id))?.inputHash, r.record.inputHash);
  await assert.rejects(executor.record(ids.viewer, r.record.id), /denied/);
  assert.equal((await executor.records(ids.owner, ids.project)).length, 1);
  assert.ok(!JSON.stringify([...audit.rows.values()]).includes('"hello"'));
});
test("denial, malformed input, unknown tool and invalid identity all audited with zero side effects", async () => {
  let count = 0;
  const { executor, audit } = setup(
    tool((i) => {
      count++;
      return { output: i, costMicros: 1 };
    }),
  );
  for (const c of [
    { ...call, callerId: ids.viewer },
    { ...call, projectId: ids.tool },
    { ...call, input: { text: 1 } },
    { ...call, name: "test.unknown" },
    { ...call, callerId: "INVALID" },
    { ...call, resource: { kind: "project" as const, id: ids.tool } },
  ])
    await assert.rejects(executor.execute(c));
  assert.equal(count, 0);
  assert.equal(audit.rows.size, 6);
  assert.ok([...audit.rows.values()].every((r) => r.outcome === "rejected" && r.costMicros === 0));
});
test("invalid output and excessive actual cost fail without result exposure; audit sanitized", async () => {
  for (const result of [
    { output: { text: 42 }, costMicros: 1 },
    { output: { text: "valid" }, costMicros: 11 },
  ]) {
    const { executor, audit } = setup(tool(() => result));
    await assert.rejects(executor.execute(call));
    assert.equal([...audit.rows.values()][0]?.outcome, "failed");
  }
});
test("timeout and abort wait for cleanup, no late work; terminal records immutable", async () => {
  for (const cancel of [false, true]) {
    let sideEffect = 0,
      cleaned = false;
    const impl: ITool = {
      start() {
        let timer: ReturnType<typeof setTimeout>;
        const result = new Promise<{ output: unknown; costMicros: number }>((resolve) => {
          timer = setTimeout(() => {
            sideEffect++;
            resolve({ output: { text: "late" }, costMicros: 1 });
          }, 200);
        });
        return {
          result,
          cancel: async () => {
            clearTimeout(timer);
            cleaned = true;
          },
        };
      },
    };
    const { executor, audit } = setup(impl, { timeoutMs: 20 });
    const controller = new AbortController();
    const p = executor.execute(call, controller.signal);
    if (cancel) setTimeout(() => controller.abort(), 5);
    await assert.rejects(p, cancel ? /cancelled/ : /timed_out/);
    assert.ok(cleaned);
    assert.equal(sideEffect, 0);
    const r = [...audit.rows.values()][0]!;
    assert.equal(r.outcome, cancel ? "cancelled" : "timed_out");
    assert.equal((await audit.finish(r.id, "succeeded", null, 0)).outcome, r.outcome);
  }
});
test("concurrent bounded budget reserves before any implementation work", async () => {
  let count = 0;
  const audit = new MemoryAudit(10);
  const { executor } = setup(
    tool((i) => {
      count++;
      return { output: i, costMicros: 10 };
    }),
    {},
    audit,
  );
  const results = await Promise.allSettled([executor.execute(call), executor.execute(call)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(count, 1);
});
test("mutation returns validated replayable commands; invalid subject/command leaves original untouched", async () => {
  const snapshot = {
    id: ids.timeline,
    projectId: ids.project,
    createdAt: "0",
    composition: {
      width: 320,
      height: 180,
      frameRate: { numerator: "30", denominator: "1" },
      durationUs: "2000000",
    },
    sources: [],
    tracks: [
      { id: ids.track, timelineId: ids.timeline, kind: "caption", clips: [], transitions: [] },
    ],
  };
  const timeline = Timeline.restore(snapshot);
  const command = parseCommand({
    schemaVersion: 1,
    id: ids.command,
    timelineId: ids.timeline,
    type: "AddCaption",
    payload: {
      captionId: ids.caption,
      trackId: ids.track,
      startUs: "0",
      endUs: "1000000",
      text: "مرحبا 😀",
    },
  });
  const stringSchema = { type: "string", maxLength: 128 };
  const payload = {
    type: "object",
    additionalProperties: false,
    required: ["captionId", "trackId", "startUs", "endUs", "text"],
    properties: Object.fromEntries(
      ["captionId", "trackId", "startUs", "endUs", "text"].map((k) => [k, stringSchema]),
    ),
  };
  const commandSchema = {
    type: "object",
    additionalProperties: false,
    required: ["schemaVersion", "id", "timelineId", "type", "payload"],
    properties: {
      schemaVersion: { type: "integer", const: 1 },
      id: stringSchema,
      timelineId: stringSchema,
      type: { ...stringSchema, const: "AddCaption" },
      payload,
    },
  };
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["commands"],
    properties: { commands: { type: "array", maxItems: 100, items: commandSchema } },
  };
  const r = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  r.register(
    manifest({
      mutating: true,
      permissions: ["project.read", "timeline.propose"],
      outputSchema: schema,
    }),
    { mode: "in-process", tool: tool(() => ({ output: { commands: [command] }, costMicros: 1 })) },
  );
  const audit = new MemoryAudit();
  const executor = new ToolExecutor(r, { ...authority, timeline: async () => timeline }, audit);
  const c = { ...call, resource: { kind: "timeline" as const, id: ids.timeline } };
  const result = await executor.execute(c);
  assert.equal(result.commands.length, 1);
  assert.equal(
    replay(timeline, { schemaVersion: 1, timelineId: ids.timeline, commands: result.commands })
      .tracks[0]?.clips.length,
    1,
  );
  assert.deepEqual(timeline.toSnapshot(), snapshot);
  await assert.rejects(executor.execute(call));
});

test("malformed roots/accessors and call grants fail closed and receive audit rows", async () => {
  const { executor, audit } = setup();
  for (const c of [
    null,
    { ...call, grants: ["shell"] },
    {
      ...call,
      input: {
        get text() {
          throw new Error("must not run getter");
        },
      },
    },
  ])
    await assert.rejects(executor.execute(c as never));
  assert.equal(audit.rows.size, 3);
  assert.ok([...audit.rows.values()].every((r) => r.outcome === "rejected"));
});
test("pre-cancelled input, instance capacity, cancellation at result exposure and observational events", async () => {
  let cleaned = 0;
  const r = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  let release: (value: { output: unknown; costMicros: number }) => void = () => undefined;
  const impl: ITool = {
    start() {
      return {
        result: new Promise((resolve) => {
          release = resolve;
        }),
        cancel: async () => {
          cleaned++;
        },
      };
    },
  };
  r.register(manifest(), { mode: "in-process", tool: impl });
  const audit = new MemoryAudit();
  const observed: string[] = [];
  const executor = new ToolExecutor(r, authority, audit, undefined, 1, (record) => {
    observed.push(record.outcome);
    return Promise.reject(new Error("event sink down"));
  });
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(executor.execute(call, pre.signal), /cancelled/);
  const c = new AbortController();
  const first = executor.execute(call, c.signal);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(executor.execute(call), /capacity_exceeded/);
  release({ output: call.input, costMicros: 1 });
  c.abort();
  await assert.rejects(first, /cancelled/);
  assert.ok(cleaned);
  assert.deepEqual(observed, ["cancelled", "rejected", "cancelled"]);
  assert.throws(() => new ToolExecutor(r, authority, audit, undefined, 0), /concurrency/);
});

test("implementation error codes/messages cannot leak credentials into audit", async () => {
  const { executor, audit } = setup(
    tool(() => {
      throw new Error("private-password-do-not-store");
    }),
  );
  await assert.rejects(executor.execute(call));
  assert.ok(!JSON.stringify([...audit.rows.values()]).includes("private-password"));
});

test("executor preserves safe input field/rule diagnostics", async () => {
  const { executor } = setup();
  await assert.rejects(executor.execute({ ...call, input: { text: 1 } }), /\/text.*type/);
});

test("timeout also bounds a stalled authority port, with no implementation side effect", async () => {
  const r = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  let effects = 0;
  r.register(manifest({ timeoutMs: 20 }), {
    mode: "in-process",
    tool: tool((i) => {
      effects++;
      return { output: i, costMicros: 1 };
    }),
  });
  const audit = new MemoryAudit();
  const executor = new ToolExecutor(
    r,
    { ...authority, authorize: () => new Promise(() => undefined) },
    audit,
  );
  await assert.rejects(executor.execute(call), /timed_out/);
  assert.equal(effects, 0);
  assert.equal([...audit.rows.values()][0]!.outcome, "timed_out");
});

test("UUID aliases, case and trailing controls are rejected before side effects", async () => {
  let effects = 0;
  const { executor, audit } = setup(
    tool((i) => {
      effects++;
      return { output: i, costMicros: 1 };
    }),
  );
  for (const invalid of [
    ids.owner.toUpperCase(),
    ids.owner + "\n",
    ids.owner + " ",
    "../" + ids.owner,
  ])
    await assert.rejects(executor.execute({ ...call, callerId: invalid }));
  assert.equal(effects, 0);
  assert.equal(audit.rows.size, 4);
});

test("QA49 F3 cleanup rejection never leaks raw errors or prevents terminal audit; primary failure wins", async () => {
  const secret = "postgres://credential@internal/private/token";
  for (const failure of [
    "execution_failed",
    "invalid_output",
    "cleanup_unconfirmed",
    "timed_out",
    "cancelled",
  ]) {
    let cleanupAttempts = 0;
    const { executor, audit } = setup(
      {
        start() {
          return {
            result:
              failure === "execution_failed"
                ? Promise.reject(new Error(secret))
                : failure === "timed_out" || failure === "cancelled"
                  ? new Promise(() => undefined)
                  : Promise.resolve({
                      output: failure === "invalid_output" ? { text: 1 } : call.input,
                      costMicros: 1,
                    }),
            cancel: async () => {
              cleanupAttempts++;
              throw new Error(secret);
            },
          };
        },
      },
      { timeoutMs: 20 },
    );
    const abort = new AbortController();
    if (failure === "cancelled") setTimeout(() => abort.abort(), 5);
    await assert.rejects(executor.execute(call, abort.signal), (error: Error) => {
      assert.ok(error.message.includes(failure));
      assert.ok(!error.message.includes(secret));
      assert.ok(!error.stack?.includes(secret));
      assert.ok(!error.stack?.includes("/workspace/"));
      assert.ok(!error.stack?.includes(" at "));
      return true;
    });
    const row = [...audit.rows.values()][0]!;
    assert.notEqual(row.outcome, "running");
    assert.equal(row.code, failure);
    assert.equal(row.cleanupStatus, "failed");
    assert.equal(row.cleanupCode, "cleanup_unconfirmed");
    assert.ok(row.durationMs !== null);
    assert.equal(cleanupAttempts, 2);
    assert.equal((await executor.record(ids.owner, row.id))?.outcome, row.outcome);
    assert.ok(!JSON.stringify(row).includes(secret));
  }
});

test("QA49 F3 independent owned escalation stops actual timer after graceful cleanup rejection", async () => {
  for (const cancellation of [false, true]) {
    let alive = false,
      effects = 0,
      escalations = 0;
    const { executor, audit } = setup(
      {
        start() {
          alive = true;
          const timer = setTimeout(() => effects++, 200);
          return {
            result: new Promise(() => undefined),
            cancel: async () => {
              throw new Error("SECRET");
            },
            forceStop: async () => {
              clearTimeout(timer);
              alive = false;
              escalations++;
            },
          };
        },
      },
      { timeoutMs: 20 },
    );
    const controller = new AbortController();
    if (cancellation) setTimeout(() => controller.abort(), 5);
    await assert.rejects(
      executor.execute(call, controller.signal),
      cancellation ? /cancelled/ : /timed_out/,
    );
    assert.equal(alive, false);
    assert.equal(effects, 0);
    assert.equal(escalations, 1);
    assert.equal([...audit.rows.values()][0]?.cleanupStatus, "succeeded");
  }
});

test("QA49 F4 historical record ownership cannot bypass current authority or list scope", async () => {
  const registry = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  registry.register(manifest(), {
    mode: "in-process",
    tool: tool((i) => ({ output: i, costMicros: 1 })),
  });
  let member = true;
  const currentAuthority = {
    ...authority,
    authorize: async (...args: Parameters<typeof authority.authorize>) => {
      if (!member) throw new Error("denied");
      await authority.authorize(...args);
    },
  };
  const executor = new ToolExecutor(registry, currentAuthority, new MemoryAudit());
  const result = await executor.execute(call);
  member = false;
  await assert.rejects(executor.record(ids.owner, result.record.id), /denied/);
  for (const limit of [1, 50, 100])
    await assert.rejects(executor.records(ids.owner, ids.project, limit), /denied/);
  member = true;
  assert.equal((await executor.record(ids.owner, result.record.id))?.outcome, "succeeded");
});
test("in-process work starts only after its durable start marker", async () => {
  const order: string[] = [];
  class Ordered extends MemoryAudit {
    override async markStarted(id: string): Promise<void> {
      await super.markStarted(id);
      order.push("marker");
    }
  }
  const { executor } = setup(
    tool((i) => {
      order.push("work");
      return { output: i, costMicros: 1 };
    }),
    {},
    new Ordered(),
  );
  await executor.execute(call);
  assert.deepEqual(order, ["marker", "work"]);
});
test("a fenced or stalled start marker never reaches the implementation", async () => {
  for (const stalled of [false, true]) {
    let effects = 0;
    class Fenced extends MemoryAudit {
      override async markStarted(): Promise<void> {
        if (stalled) await new Promise(() => undefined);
        throw new ToolError("timed_out");
      }
    }
    const { executor, audit } = setup(
      tool((i) => {
        effects++;
        return { output: i, costMicros: 1 };
      }),
      { timeoutMs: 30 },
      new Fenced(),
    );
    await assert.rejects(executor.execute(call), { code: "timed_out" });
    assert.equal(effects, 0);
    const [row] = [...audit.rows.values()];
    assert.equal(row!.outcome, "timed_out");
    assert.equal(row!.cleanupStatus, "not_required");
  }
});
/** The settling write, as PostgresToolAuditRepository.finish decides it under the audit lock.
 * The real decision is covered in tests/integration; here only its effect on the caller. */
class DecidedAudit extends MemoryAudit {
  readonly writes: string[] = [];
  constructor(
    private readonly decide: () => "cancelled" | "timed_out" | null,
    /** Runs while the write waits for its lock. */
    private readonly during: () => void | Promise<void> = () => undefined,
  ) {
    super();
  }
  override async finish(
    ...[id, outcome, code, cost, settlement]: Parameters<MemoryAudit["finish"]>
  ): ReturnType<MemoryAudit["finish"]> {
    this.writes.push(`finish ${outcome}`);
    await this.during();
    const decided = this.decide();
    return decided
      ? super.finish(id, decided, decided, 10, { ...settlement, costBasis: "reserved" })
      : super.finish(id, outcome, code, cost, settlement);
  }
  override async requestStop(...args: Parameters<MemoryAudit["requestStop"]>): Promise<void> {
    this.writes.push(`stop ${args[1]}`);
    await super.requestStop(...args);
  }
}
const observe = (audit: MemoryAudit, impl: ITool, change: Parameters<typeof manifest>[0] = {}) => {
  const registry = new ToolRegistry(UNREVIEWED_TEST_TOOLS);
  registry.register(manifest(change), { mode: "in-process", tool: impl });
  const emitted: ExecutionRecord[] = [];
  const executor = new ToolExecutor(registry, authority, audit, undefined, 4, (r) => {
    emitted.push(r);
  });
  return { executor, emitted };
};
test("a success closed by settlement reports the durable code, never a local abort", async () => {
  for (const decided of ["timed_out", "cancelled"] as const)
    for (const local of ["none", "cancelled", "timed_out"] as const) {
      const controller = new AbortController();
      const audit = new DecidedAudit(
        () => decided,
        async () => {
          if (local === "cancelled") controller.abort();
          if (local === "timed_out") await new Promise((r) => setTimeout(r, 150));
        },
      );
      let cleanups = 0;
      const { executor, emitted } = observe(
        audit,
        {
          start: (input) => ({
            result: Promise.resolve({ output: input, costMicros: 1 }),
            cancel: async () => void cleanups++,
          }),
        },
        local === "timed_out" ? { timeoutMs: 100 } : {},
      );
      await assert.rejects(executor.execute(call, controller.signal), (error: ToolError) => {
        const [row] = [...audit.rows.values()];
        assert.equal(error.code, decided);
        assert.equal(error.message, `Tool execution ${row!.id}: ${decided}`);
        assert.equal(row!.outcome, decided);
        assert.equal(row!.costMicros, 10);
        assert.equal(row!.costBasis, "reserved");
        assert.deepEqual(emitted, [row]);
        return true;
      });
      assert.deepEqual(audit.writes, ["finish succeeded"]);
      assert.equal(cleanups, 1);
    }
});
test("a cancellation during an on-time settlement does not undo the durable success", async () => {
  const controller = new AbortController();
  const audit = new DecidedAudit(
    () => null,
    () => controller.abort(),
  );
  const { executor, emitted } = observe(
    audit,
    tool((i) => ({ output: i, costMicros: 1 })),
  );
  const { record, output } = await executor.execute(call, controller.signal);
  assert.equal(record.outcome, "succeeded");
  assert.deepEqual(output, call.input);
  assert.deepEqual(emitted, [record]);
  assert.deepEqual(audit.writes, ["finish succeeded"]);
});
test("a failure that another writer already settled reports that writer's code", async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const audit = new MemoryAudit();
    const { executor, emitted } = observe(
      audit,
      tool(async () => {
        const [id] = [...audit.rows.keys()];
        await audit.finish(id!, "timed_out", "timed_out", 10, { costBasis: "reserved" });
        if (cancel) controller.abort();
        throw new ToolError("execution_failed");
      }),
    );
    await assert.rejects(executor.execute(call, controller.signal), { code: "timed_out" });
    const [row] = [...audit.rows.values()];
    assert.equal(row!.code, "timed_out");
    assert.deepEqual(emitted, [row]);
  }
});

test("US-319: a bare executor refuses an unreviewed tool before it reserves, starts or queues", async () => {
  const [crop] = editingToolManifests(10).filter((m) => m.name === "editing.crop-video");
  const input = { assetId: ids.command, x: 0, y: 0, width: 64, height: 64 };
  const properties = crop!.inputSchema.properties as Record<string, unknown>;
  const withLogo = {
    ...crop!,
    inputSchema: {
      ...crop!.inputSchema,
      required: [...(crop!.inputSchema.required as string[]), "logoAssetId"],
      properties: { ...properties, logoAssetId: properties.assetId },
    },
  };
  class AdmissionAudit extends MemoryAudit {
    readonly admissions: string[] = [];
    override async reserve(...args: Parameters<MemoryAudit["reserve"]>): Promise<void> {
      this.admissions.push("reserve");
      await super.reserve(...args);
    }
    override async markStarted(id: string): Promise<void> {
      this.admissions.push("start");
      await super.markStarted(id);
    }
  }
  const run = async (m: ToolManifest, mode: "remote" | "in-process", value: unknown) => {
    const registry = new ToolRegistry();
    let effects = 0;
    const start = () => {
      effects++;
      return { result: Promise.reject(new ToolError("remote_failed")), cancel: async () => {} };
    };
    registry.register(
      m,
      mode === "remote" ? { mode, target: "render" } : { mode, tool: { start } },
    );
    const audit = new AdmissionAudit();
    const executor = new ToolExecutor(registry, authority, audit, {
      start: async () => start(),
      reconcile: async () => [],
    });
    const { name, version } = m;
    const error = await executor.execute({ ...call, name, version, input: value }).then(
      () => assert.fail("must reject"),
      (e: unknown) => e as ToolError,
    );
    const [record] = [...audit.rows.values()];
    return { error, record: record!, effects, admissions: audit.admissions };
  };
  // Cost 0 has no validation charge, which only a remote binding may declare.
  const [local] = editingToolManifests(0).filter((m) => m.name === "editing.crop-video");
  for (const [m, mode, value] of [
    [manifest(), "in-process", call.input],
    [manifest(), "remote", call.input],
    [{ ...crop!, version: "1.1.0" }, "remote", input],
    [withLogo, "remote", { ...input, logoAssetId: ids.track }],
    [{ ...crop!, permissions: [...crop!.permissions, "analysis.read"] }, "remote", input],
    [local!, "in-process", input],
  ] as const) {
    const { error, record, effects, admissions } = await run(m, mode, value);
    // The caller learns the code and the execution, not what the review found.
    assert.deepEqual(
      [error.code, error.message],
      ["denied", `Tool execution ${record.id}: denied`],
    );
    assert.deepEqual(
      [record.toolName, record.outcome, record.code, record.costMicros, record.costBasis],
      [m.name, "rejected", "denied", 0, "none"],
    );
    assert.deepEqual([effects, admissions], [0, []]);
  }
  // Control: the reviewed tool of a registry like that is reserved and queued.
  const { error, effects, admissions, record } = await run(crop!, "remote", input);
  assert.deepEqual(admissions, ["reserve"]);
  assert.deepEqual(
    [error.code, effects, record.outcome, record.costMicros],
    ["remote_failed", 1, "failed", 10],
  );
});
