import type { Pool } from "pg";
import { readRenderTraceParents } from "@editagent/agent-core";
import type { AgentRenderTraces } from "../application/agent-runs.js";
import { TELEMETRY_LIMITS } from "./database-pool.js";

/**
 * Reads the traces of waiting agent renders over the pool of createTelemetryPool.
 *
 * The caller may stop waiting at any time, so each lookup bounds itself: the pool limits the
 * wait for a connection and for the statement, and there are never more lookups than
 * connections. A lookup counts until its connection is back or closed. One that finds no free
 * place answers "no trace" at once; it never queues.
 */
export class PostgresRenderTraces implements AgentRenderTraces {
  private active = 0;

  constructor(private readonly pool: Pick<Pool, "connect">) {}

  async renderTraceParents(actor: string, project: string): Promise<readonly string[]> {
    if (this.active >= TELEMETRY_LIMITS.connections) return [];
    this.active += 1;
    try {
      return await this.read(actor, project);
    } finally {
      this.active -= 1;
    }
  }

  private async read(actor: string, project: string): Promise<readonly string[]> {
    const started = performance.now();
    const client = await this.pool.connect();
    // A blocked event loop can deliver a connection after its limit. Start no statement then.
    if (performance.now() - started >= TELEMETRY_LIMITS.acquireMs) {
      client.release();
      return [];
    }
    let healthy = false;
    try {
      const found = await readRenderTraceParents(client, actor, project);
      healthy = true;
      return found;
    } finally {
      // After any failure the state of the connection is uncertain, so close it.
      client.release(!healthy);
    }
  }
}
