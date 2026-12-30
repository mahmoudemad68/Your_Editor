import { RedisJobEventPublisher } from "@editagent/job-queue";
import { assertValidationSandbox } from "./infrastructure/media-validator.js";
import { Pool } from "pg";
import { BullMqJobQueue, observePostgresPool, postgresAndRedisReady } from "@editagent/job-queue";
import {
  createServiceLogger,
  recordError,
  startHealthServer,
  startTelemetry,
  stopTelemetry,
} from "@editagent/shared";
import { consumeMediaJobs } from "./consume-media-jobs.js";
import { consumeAnalysis } from "./consume-analysis.js";
import {
  jobScratchRoot,
  loadMediaWorkerConfig,
  loadTelemetryConfig,
} from "./infrastructure/config.js";
import { removeStaleJobScratch } from "./infrastructure/job-resources.js";
import { mediaAdapterPackage } from "./infrastructure/marker.js";

export async function main(): Promise<void> {
  const config = loadMediaWorkerConfig();
  assertValidationSandbox();
  await startTelemetry(loadTelemetryConfig());
  const logger = createServiceLogger("media-worker");
  const pool = new Pool({ connectionString: config.databaseUrl });
  observePostgresPool(pool, () => {
    logger.error({ errorCode: "postgres_connection_lost" }, "postgres.pool.disconnected");
  });
  const queue = new BullMqJobQueue(config.redisUrl, {
    events: new RedisJobEventPublisher(pool, config.redisUrl),
  });
  const health = startHealthServer(config.healthPort, {
    ready: () => postgresAndRedisReady(pool, config.redisUrl),
  });
  logger.info({ component: mediaAdapterPackage }, "service.started");
  removeStaleJobScratch(jobScratchRoot()).catch(() => {
    logger.error({ errorCode: "stale_scratch_not_removed" }, "service.scratch.cleanup_failed");
  });
  const shutdown = new AbortController();
  const consuming = consumeMediaJobs(
    pool,
    queue,
    logger,
    config.mediaInspectQueue,
    shutdown.signal,
  ).catch((error: unknown) => {
    recordError("media.consumer", error);
    logger.error({ errorCode: "consumer_stopped" }, "service.consumer.stopped");
  });
  const analyzing = consumeAnalysis(
    pool,
    queue,
    config.mediaInspectQueue,
    shutdown.signal,
    config.analysis,
    config.ffmpegPath,
  ).catch((error: unknown) => {
    recordError("analysis.consumer", error);
    logger.error({ errorCode: "analysis_consumer_stopped" }, "service.analysis.stopped");
  });
  const stop = async () => {
    shutdown.abort();
    health.close();
    // Close Redis first to unblock consumers during dependency outages. The
    // queue fences late client construction after an in-flight SQL await.
    await queue.close(true);
    await consuming;
    await analyzing;
    await pool.end();
    await stopTelemetry();
  };
  process.once("SIGTERM", () => {
    void stop();
  });
  process.once("SIGINT", () => {
    void stop();
  });
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
