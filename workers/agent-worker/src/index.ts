import { PostgresAgentRuns, consumeAgentRuns } from "@editagent/agent-core";
import { BullMqJobQueue, observePostgresPool, postgresAndRedisReady } from "@editagent/job-queue";
import {
  createServiceLogger,
  startHealthServer,
  recordError,
  startTelemetry,
  stopTelemetry,
  WORKER_HEALTH_PORT,
} from "@editagent/shared";
import { Pool } from "pg";
import {
  agentStartupMessage,
  loadAgentWorkerConfig,
  loadTelemetryConfig,
} from "./infrastructure/config.js";

export async function main(): Promise<void> {
  const config = loadAgentWorkerConfig();
  await startTelemetry(loadTelemetryConfig());
  const logger = createServiceLogger("agent-worker");
  const pool = new Pool({
    connectionString: config.databaseUrl,
    // The least that AGENT_RUN_CONCURRENCY needs; see checkedRunConcurrency.
    max: 10,
    connectionTimeoutMillis: 1000,
    query_timeout: 2000,
  });
  observePostgresPool(pool, () =>
    logger.error({ errorCode: "postgres_connection_lost" }, "postgres.pool.disconnected"),
  );
  const queue = new BullMqJobQueue(config.redisUrl),
    stop = new AbortController();
  const health = startHealthServer(WORKER_HEALTH_PORT, {
    ready: async () => {
      if (!(await postgresAndRedisReady(pool, config.redisUrl))) return false;
      try {
        await pool.query("SELECT id FROM agent_runs LIMIT 0");
        return true;
      } catch {
        return false;
      }
    },
  });
  const consuming = consumeAgentRuns(new PostgresAgentRuns(pool), queue, stop.signal, () => {
    recordError("agent.consumer", { code: "agent_consumer_failed" });
    logger.error({ errorCode: "agent_consumer_failed" }, "agent.consumer.failed");
  });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    stop.abort();
    health.close();
    await queue.close(true);
    await consuming;
    await pool.end();
    await stopTelemetry();
  };
  process.once("SIGTERM", () => {
    void close();
  });
  process.once("SIGINT", () => {
    void close();
  });
  logger.info({ driver: "infrastructure-v1", planner: "not_configured" }, "service.started");
}
if (require.main === module)
  void main().catch((error: unknown) => {
    process.stderr.write(`${agentStartupMessage(error)}\n`);
    process.exitCode = 1;
  });
