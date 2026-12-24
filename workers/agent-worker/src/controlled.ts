import { Timeline } from "@editagent/domain";
import {
  AgentError,
  PostgresAgentRuns,
  PostgresAgentContextSource,
  consumeControlledAgentRuns,
  runControlledAgentLoop,
  runInfrastructure,
  type LanguageModel,
  type AgentRenderPort,
  type PromptRegistry,
  assertControlledReplayPermit,
  type ControlledReplayPermit,
  type ContextToolPolicy,
} from "@editagent/agent-core";
import {
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  ToolExecutor,
  ToolRegistry,
  registerEditingTools,
  registerHighlightTools,
  HIGHLIGHT_TOOL,
  PostgresCaptionEvidence,
  assertReviewedToolSurface,
  contentHash,
} from "@editagent/tool-sdk";
import { createServiceLogger } from "@editagent/shared";
import type { JobQueue } from "@editagent/domain";
import type { Pool } from "pg";

export interface ControlledWorkerComposition {
  pool: Pool;
  queue: JobQueue;
  modelForRun: (runId: string) => Promise<LanguageModel>;
  render: AgentRenderPort;
  prompts?: PromptRegistry;
  permit: ControlledReplayPermit;
}
/** Library entry for explicitly invoked isolated qualification. Normal index.ts
 * never imports/selects this function, even if environment flags are injected.
 * Uses actual PG/BullMQ and Tool SDK, not a scripted effect executor. */
export async function consumeControlledWorker(
  c: ControlledWorkerComposition,
  signal: AbortSignal,
  onError: () => void,
): Promise<void> {
  assertControlledReplayPermit(c.permit);
  const runs = new PostgresAgentRuns(c.pool, c.permit);
  const authority = new PostgresToolAuthority(c.pool, async (project, id) => {
    const row = (
      await c.pool.query<{ snapshot: unknown; state_sha256: string }>(
        "SELECT snapshot,state_sha256 FROM editing_timelines WHERE id=$1 AND project_id=$2",
        [id, project],
      )
    ).rows[0];
    if (!row || contentHash(row.snapshot) !== row.state_sha256) throw new AgentError("fenced");
    return Timeline.restore(row.snapshot);
  });
  const evidence = new PostgresCaptionEvidence(c.pool);
  const registry = registerHighlightTools(
    registerEditingTools(new ToolRegistry(), authority),
    authority,
    evidence,
  );
  assertReviewedToolSurface(registry);
  // Standard output carries the qualification receipt, so rejections go to standard error.
  const logger = createServiceLogger("agent-worker", process.stderr);
  // A run is shown only the tools of its own kind. The run grant narrows them again.
  const contextSource = (pins: ContextToolPolicy["pins"]) =>
    new PostgresAgentContextSource(c.pool, registry, {
      pins,
      creativity: ["conservative", "balanced", "creative"],
    });
  const timedEdits = contextSource([
    { name: "editing.trim-video", version: "1.0.0" },
    { name: "editing.split-video", version: "1.0.0" },
    { name: "editing.remove-ranges", version: "1.0.0" },
  ]);
  const highlights = contextSource([HIGHLIGHT_TOOL]);
  const executor = new ToolExecutor(
    registry,
    authority,
    new PostgresToolAuditRepository(c.pool, 1_000_000),
  );
  await consumeControlledAgentRuns(runs, c.queue, signal, onError, async (_runs, id, jobSignal) => {
    const row = (
      await c.pool.query<{ runtime_driver: string; configuration_version: string | null }>(
        "SELECT r.runtime_driver,s.configuration->>'schemaVersion' AS configuration_version FROM agent_runs r LEFT JOIN agent_loop_sessions s ON s.run_id=r.id WHERE r.id=$1",
        [id],
      )
    ).rows[0];
    if (row?.runtime_driver !== "controlled-loop-v1") return runInfrastructure(runs, id, jobSignal);
    const model = await c.modelForRun(id);
    await runControlledAgentLoop(
      {
        runs,
        source: row.configuration_version === "1.1.0" ? highlights : timedEdits,
        evidence,
        registry,
        authority,
        executor,
        model,
        render: c.render,
        onToolRejected: (r) =>
          logger.warn(
            {
              jobId: r.runId,
              subjectId: r.projectId,
              component: r.toolName ? `${r.toolName}@${r.toolVersion}` : "unregistered_tool",
              errorCode: r.code,
            },
            "agent.tool.rejected",
          ),
        onHighlightRefused: (r) =>
          logger.warn(
            {
              jobId: r.runId,
              subjectId: r.projectId,
              component: `${HIGHLIGHT_TOOL.name}@${HIGHLIGHT_TOOL.version}`,
              errorCode: `highlight_${r.code}`,
            },
            "agent.highlights.refused",
          ),
        ...(c.prompts ? { prompts: c.prompts } : {}),
      },
      id,
      jobSignal,
    );
  });
}
