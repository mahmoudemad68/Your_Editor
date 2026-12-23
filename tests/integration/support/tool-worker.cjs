// Fixed test worker: a separate OS process, so SIGKILL hits the real consumer, PG and BullMQ.
const process = require("node:process");
const { randomBytes } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { Pool } = require("pg");
const sdk = require("../../../packages/tool-sdk/dist/index.js");
const { UNREVIEWED_TEST_TOOLS } = require("../../../packages/tool-sdk/dist/unreviewed-tools.js");
const jobsSdk = require("../../../packages/job-queue/dist/index.js");
const { instant, createUuidV7 } = require("../../../packages/domain/dist/index.js");
process.once("message", async ({ manifest, rejectInput, pause }) => {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${process.env.TOOL_TEST_SCHEMA}`,
    connectionTimeoutMillis: 1000,
    statement_timeout: 2000,
    max: 4,
  });
  const jobs = new jobsSdk.PostgresJobRepository(pool);
  const queue = new jobsSdk.BullMqJobQueue(process.env.REDIS_URL, {
    events: new jobsSdk.RedisJobEventPublisher(pool, process.env.REDIS_URL),
    lockDurationMs: 2000,
    stalledIntervalMs: 200,
  });
  const registry = new sdk.ToolRegistry(UNREVIEWED_TEST_TOOLS);
  registry.register(manifest, { mode: "remote", target: "media" });
  const calls = new sdk.PostgresRemoteCallStore(pool);
  const gate = async (stage) => {
    if (pause !== stage) return;
    process.send({ stage });
    await new Promise(() => {});
  };
  const noteCleanup = calls.noteCleanup.bind(calls);
  calls.noteCleanup = async (id, status) => {
    if (status === "unconfirmed") await gate("before-start");
    await noteCleanup(id, status);
    if (status === "unconfirmed") await gate("after-start");
  };
  const reject = calls.reject.bind(calls);
  calls.reject = async (...args) => {
    await reject(...args);
    await gate("after-receipt");
  };
  const implementation = {
    start(input) {
      process.send({ stage: "effect" });
      return {
        result: rejectInput
          ? Promise.reject(new sdk.ToolError("invalid_input"))
          : Promise.resolve({ output: input, costMicros: 0 }),
        cancel: async () => undefined,
      };
    },
  };
  const consumer = new sdk.RemoteToolConsumer(
    registry,
    new sdk.PostgresToolAuthority(pool, async () => {
      throw new sdk.ToolError("invalid_subject");
    }),
    calls,
    new sdk.PostgresToolAuditRepository(pool, 0),
    queue,
    new Map([[`${manifest.name}@${manifest.version}`, implementation]]),
    "media",
  );
  const deps = {
    jobs,
    queue,
    supervisor: new sdk.RemoteToolSupervisor(
      consumer,
      (code) => new jobsSdk.PermanentJobError(code),
      () => new jobsSdk.JobCancelledError(),
    ),
    now: () => instant(BigInt(Date.now())),
    newAttemptId: () => createUuidV7(Date.now(), randomBytes(10)),
  };
  process.send({ stage: "ready" });
  // The parent always ends this process with SIGKILL.
  for (;;) {
    await jobsSdk.runNextJob(deps, "tools-media-v1", { modulePath: "fixed", exportName: "fixed" });
    await delay(10);
  }
});
