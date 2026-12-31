import { builtinComponents } from "@editagent/components";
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
  type LoopPermit,
  type ContextToolPolicy,
} from "@editagent/agent-core";
import {
  PostgresToolAuditRepository,
  PostgresToolAuthority,
  ToolExecutor,
  ToolRegistry,
  registerEditingTools,
  registerHighlightTools,
  registerCaptionTools,
  registerComponentTools,
  registerFontTools,
  registerMemoryTool,
  registerReframeTool,
  ToolError,
  HIGHLIGHT_TOOL,
  PostgresCaptionEvidence,
  PostgresAudioEvidence,
  registerAudioTools,
  registerMusicSelectionTool,
  PostgresMusicLibrary,
  PostgresAssetSearch,
  registerBrollTool,
  searchedBroll,
  INSERT_BROLL_TOOL,
  SELECT_MUSIC_TOOL,
  PostgresCreativeMemoryStore,
  assertReviewedToolSurface,
  contentHash,
} from "@editagent/tool-sdk";
import { createServiceLogger, type JsonLogger } from "@editagent/shared";
import type { JobQueue } from "@editagent/domain";
import { cancelJob, enqueueJob, waitForSchema } from "@editagent/job-queue";
import type { Pool } from "pg";
import { REQUIRED_SCHEMA } from "./infrastructure/required-schema.js";
import { ledgerJobs } from "./render-port.js";

export interface ControlledWorkerComposition {
  pool: Pool;
  queue: JobQueue;
  modelForRun: (runId: string) => Promise<LanguageModel>;
  render: AgentRenderPort;
  prompts?: PromptRegistry;
  permit: LoopPermit;
  /** Default: standard error, because the standard output of a qualification carries its receipt. */
  logger?: JsonLogger;
  /** How long a run waits for its render. Default: AGENT_RENDER_BUDGET_MS. */
  renderBudgetMs?: number;
  /** How many runs are handled at the same time. Default: AGENT_RUN_CONCURRENCY. */
  concurrency?: number;
}
/** The consumer that can plan: an isolated qualification, or index.ts when the operator turned a
 * planner on. Without a permit it consumes nothing. Uses actual PG/BullMQ and the Tool SDK, not a
 * scripted effect executor. */
export async function consumeControlledWorker(
  c: ControlledWorkerComposition,
  signal: AbortSignal,
  onError: () => void,
): Promise<void> {
  const runs = new PostgresAgentRuns(c.pool, c.permit);
  // Throws without a permit, before anything is registered or consumed.
  runs.loopProfile();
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
    // The transcript lets the cuts of a cleanup snap to words. The cost is the default.
    registerEditingTools(new ToolRegistry(), authority, undefined, evidence),
    authority,
    evidence,
  );
  registerCaptionTools(registry, authority, evidence);
  const audio = new PostgresAudioEvidence(c.pool);
  registerAudioTools(registry, authority, audio);
  registerMusicSelectionTool(registry, authority, audio, new PostgresMusicLibrary(c.pool));
  // The AI worker turns the words into vectors. Without it, a run gets no B-roll and says so.
  const jobs = ledgerJobs(c.pool, c.queue);
  registerBrollTool(
    registry,
    authority,
    evidence,
    searchedBroll(
      new PostgresAssetSearch(c.pool, {
        enqueue: (input) => enqueueJob(jobs, input),
        cancel: async (id) => {
          await cancelJob(jobs, id);
        },
      }),
    ),
  );
  // Registered, but no run kind pins it and no capability grants it: no stage chooses a font yet.
  registerFontTools(registry, authority);
  // The same: an edit plan has no step for a component yet, so no run gets these two.
  registerComponentTools(registry, authority, builtinComponents);
  // No subject track is stored before US-207. A call that names one is refused.
  registerReframeTool(registry, authority, {
    async read() {
      throw new ToolError("invalid_subject");
    },
  });
  // No run kind pins it: trusted code records the style of a finished run that has the grant.
  const memory = new PostgresCreativeMemoryStore(c.pool);
  registerMemoryTool(registry, memory);
  assertReviewedToolSurface(registry);
  const logger = c.logger ?? createServiceLogger("agent-worker", process.stderr);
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
  const shortForm = contextSource([
    HIGHLIGHT_TOOL,
    { name: "editing.remove-ranges", version: "1.0.0" },
    { name: "editing.reframe-video", version: "1.0.0" },
    { name: "editing.add-caption", version: "1.0.0" },
    // Only a run whose creator asked for music or for B-roll has their grant.
    SELECT_MUSIC_TOOL,
    INSERT_BROLL_TOOL,
  ]);
  const revisions = contextSource([
    { name: "editing.remove-ranges", version: "1.0.0" },
    { name: "editing.split-video", version: "1.0.0" },
    { name: "editing.update-caption-style", version: "1.0.0" },
    { name: "editing.mix-audio", version: "2.0.0" },
  ]);
  const executor = new ToolExecutor(
    registry,
    authority,
    new PostgresToolAuditRepository(c.pool, 1_000_000),
    undefined,
    undefined,
    undefined,
    memory,
  );
  const drive = async (_runs: PostgresAgentRuns, id: string, jobSignal: AbortSignal) => {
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
        source:
          row.configuration_version === "1.4.0"
            ? revisions
            : row.configuration_version === "1.3.0"
              ? shortForm
              : row.configuration_version === "1.1.0"
                ? highlights
                : timedEdits,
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
        onShortFormRefused: (r) =>
          logger.warn(
            {
              jobId: r.runId,
              subjectId: r.projectId,
              component: r.platform ?? "no_platform",
              errorCode: `short_form_${r.code}`,
              requestedDurationUs: r.requestedDurationUs,
              maximumDurationUs: r.maximumDurationUs,
            },
            "agent.short_form.refused",
          ),
        onRevisionRefused: (r) =>
          logger.warn(
            { jobId: r.runId, subjectId: r.projectId, errorCode: `revision_${r.reason}` },
            "agent.revision.refused",
          ),
        onStageSkipped: (s) =>
          logger.info(
            {
              jobId: s.runId,
              subjectId: s.projectId,
              stage: s.stage,
              errorCode: `stage_${s.reason}`,
            },
            "agent.stage.skipped",
          ),
        onMemoryDeviation: (d) =>
          logger.warn(
            {
              jobId: d.runId,
              subjectId: d.projectId,
              component: d.field,
              errorCode: d.code,
              remembered: d.remembered,
              proposed: d.proposed,
              tolerance: d.tolerance,
            },
            "agent.memory.deviation",
          ),
        ...(c.prompts ? { prompts: c.prompts } : {}),
        ...(c.renderBudgetMs === undefined ? {} : { renderBudgetMs: c.renderBudgetMs }),
      },
      id,
      jobSignal,
    );
  };
  const current = await waitForSchema(c.pool, REQUIRED_SCHEMA, signal, {
    onWaiting: (missing) =>
      logger.warn({ errorCode: "schema_outdated", component: missing.join() }, "schema.waiting"),
  });
  if (!current) return;
  await consumeControlledAgentRuns(runs, c.queue, signal, onError, drive, c.concurrency, c.render);
}
