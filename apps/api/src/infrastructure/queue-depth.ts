import { type QueueSample } from "@editagent/shared";
import { type Pool } from "pg";

/**
 * Unfinished jobs per queue and state, from the ledger. PostgreSQL is the state record, so a
 * job that Redis lost is counted too. `updated_at` is when the job entered its state.
 */
export async function readQueueDepth(pool: Pick<Pool, "query">): Promise<readonly QueueSample[]> {
  const result = await pool.query<{
    queue_name: string;
    status: string;
    jobs: number;
    oldest_seconds: number;
  }>(
    `SELECT queue_name, status, count(*)::integer AS jobs,
            GREATEST(0, extract(epoch FROM clock_timestamp()) - min(updated_at) / 1000.0)::float8
              AS oldest_seconds
     FROM jobs
     WHERE status IN ('Queued', 'Retrying', 'Running')
     GROUP BY queue_name, status`,
  );
  return result.rows.map((row) => ({
    queue: row.queue_name,
    state: row.status,
    jobs: row.jobs,
    oldestSeconds: row.oldest_seconds,
  }));
}
