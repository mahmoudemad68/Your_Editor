import {
  PostgresAgentRuns,
  configuredPlanner,
  consumeAgentRuns,
  plannerModel,
  readPlannerKey,
} from "@editagent/agent-core";
import {
  BullMqJobQueue,
  observePostgresPool,
  postgresAndRedisReady,
  SchemaMissingError,
  waitForSchema,
} from "@editagent/job-queue";
import {
  createServiceLogger,
  startHealthServer,
  recordError,
  startTelemetry,
  stopTelemetry,
  WORKER_HEALTH_PORT,
} from "@editagent/shared";
import { Pool } from "pg";
import { consumeControlledWorker } from "./controlled.js";
import {
  agentStartupMessage,
  loadAgentWorkerConfig,
  loadTelemetryConfig,
} from "./infrastructure/config.js";
import { REQUIRED_SCHEMA } from "./infrastructure/required-schema.js";
import { LedgerRenderPort } from "./render-port.js";
import { QueueTimelineRenderPort } from "./render-queue-port.js";

export async function main(): Promise<void> {
  const config = loadAgentWorkerConfig();
  // Before anything connects or consumes: with an unreadable key the worker does not start. The key
  // stays in this closure and goes nowhere but into the header of a request to the provider.
  const enabled = config.planner && {
    planner: configuredPlanner(config.planner),
    key: readPlannerKey(config.planner.apiKeyFile),
    renderVersion: config.planner.renderVersion,
    component: `${config.planner.provider}:${config.planner.model}`,
  };
  await startTelemetry(loadTelemetryConfig());
  const logger = createServiceLogger("agent-worker");
  const pool = new Pool({
    connectionString: config.databaseUrl,
    // The least that AGENT_RUN_CONCURRENCY and the render cleanup need; see checkedRunConcurrency.
    max: 11,
    connectionTimeoutMillis: 1000,
    // A planner reads whole transcripts and timelines.
    query_timeout: enabled ? 5000 : 2000,
  });
  observePostgresPool(pool, () =>
    logger.error({ errorCode: "postgres_connection_lost" }, "postgres.pool.disconnected"),
  );
  const queue = new BullMqJobQueue(config.redisUrl),
    // Renders are offered and cancelled again until that is done, so a command of this client fails when
    // Redis has not answered it after a second. That is no limit for a whole call: the first publication
    // still waits until BullMQ is connected. A cancellation has a limit of its own, in the render port.
    renders = new BullMqJobQueue(config.redisUrl, { commandTimeoutMs: 1000 }),
    stop = new AbortController();
  let schemaReady = false;
  const health = startHealthServer(WORKER_HEALTH_PORT, {
    ready: async () => {
      if (!schemaReady || !(await postgresAndRedisReady(pool, config.redisUrl))) return false;
      try {
        await pool.query("SELECT id FROM agent_runs LIMIT 0");
        return true;
      } catch {
        return false;
      }
    },
  });
  const onError = () => {
    recordError("agent.consumer", { code: "agent_consumer_failed" });
    logger.error({ errorCode: "agent_consumer_failed" }, "agent.consumer.failed");
  };
  const consuming = (async () => {
    // Before either consumer, so nothing takes a run or cleans up a render on an older schema.
    schemaReady = await waitForSchema(pool, REQUIRED_SCHEMA, stop.signal, {
      onWaiting: (missing) =>
        logger.warn({ errorCode: "schema_outdated", component: missing.join() }, "schema.waiting"),
    });
    if (!schemaReady) return;
    if (enabled)
      await consumeControlledWorker(
        {
          pool,
          queue,
          modelForRun: async () => plannerModel(enabled.planner, () => enabled.key),
          render: new QueueTimelineRenderPort(pool, renders, enabled.renderVersion),
          permit: enabled.planner.permit,
          logger,
        },
        stop.signal,
        onError,
      );
    else
      await consumeAgentRuns(
        new PostgresAgentRuns(pool),
        queue,
        stop.signal,
        onError,
        // It starts no render. It cancels those of runs that an earlier planner left behind.
        new LedgerRenderPort(pool, renders),
      );
  })();
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    stop.abort();
    health.close();
    await Promise.all([queue.close(true), renders.close(true)]);
    await consuming.catch(() => undefined);
    await pool.end();
    await stopTelemetry();
  };
  consuming.catch((error: unknown) => {
    const outdated = error instanceof SchemaMissingError;
    logger.error(
      { errorCode: outdated ? "schema_outdated" : "agent_consumer_failed" },
      outdated ? "schema.wait.expired" : "agent.consumer.failed",
    );
    process.exitCode = 1;
    void close();
  });
  process.once("SIGTERM", () => {
    void close();
  });
  process.once("SIGINT", () => {
    void close();
  });
  logger.info({ component: enabled?.component ?? "planner:not_configured" }, "service.started");
}
if (require.main === module)
  void main().catch((error: unknown) => {
    process.stderr.write(`${agentStartupMessage(error)}\n`);
    process.exitCode = 1;
  });
