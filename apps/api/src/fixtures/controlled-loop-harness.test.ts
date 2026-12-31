/** The controlled loop on the harness of `agent-runs-harness.test.ts`: a permit for replayed models and
 * a render boundary that is explicitly stubbed. Stripped from production images. */
import assert from "node:assert/strict";
import { type TestContext } from "node:test";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import {
  PostgresAgentRuns,
  newAgentId,
  PostgresAgentContextSource,
  type AgentRenderPort,
  type AgentRenderProof,
  type LanguageModel,
  createControlledReplayPermit,
} from "@editagent/agent-core";
import { type LoopConfiguration, type LoopConfigurationV1 } from "@editagent/schemas";
import { qualificationModel } from "./agent-loop-provider.test.js";
import { Timeline, renderDimensions } from "@editagent/domain";
import {
  contentHash,
  ToolExecutor,
  ToolRegistry,
  registerEditingTools,
  PostgresToolAuthority,
  PostgresToolAuditRepository,
} from "@editagent/tool-sdk";
import {
  agentRunsTest,
  type AgentFixture,
  type AgentRunsWorld,
} from "./agent-runs-harness.test.js";

function controlledLoop({ pool, owner }: AgentRunsWorld) {
  const permit = createControlledReplayPermit({
    nodeEnvironment: "test",
    runtime: "development",
    qualification: "isolated-v1",
  });
  const runs = new PostgresAgentRuns(pool, permit);
  const configuration: LoopConfigurationV1 = {
    schemaVersion: "1.0.0",
    creator: {
      request: "Trim and split the existing source.",
      preferences: "",
      creativity: "conservative",
    },
    requiredCapabilities: ["trim", "split", "render"],
    analysisRequirement: "none",
    limits: {
      maxIterations: 8,
      maxTools: 8,
      reservedTokens: 500000,
      reservedCostMicros: 10000,
      maxOutputTokens: 2048,
    },
  };
  const compose = async (f: AgentFixture, model = qualificationModel(f.snapshot)) => {
    const authority = new PostgresToolAuthority(pool, async (project, id) =>
      Timeline.restore(
        (
          await pool.query("SELECT snapshot FROM editing_timelines WHERE id=$1 AND project_id=$2", [
            id,
            project,
          ])
        ).rows[0]!.snapshot,
      ),
    );
    const registry = registerEditingTools(new ToolRegistry(), authority),
      source = new PostgresAgentContextSource(pool, registry, {
        pins: [
          { name: "editing.trim-video", version: "1.0.0" },
          { name: "editing.split-video", version: "1.0.0" },
        ],
        creativity: ["conservative"],
      });
    let proof: AgentRenderProof | null = null;
    const renderId = newAgentId();
    let starts = 0;
    const render: AgentRenderPort = {
      async start(input) {
        starts++;
        const s = input.timeline.toSnapshot(),
          // 25 fps. The renderer fills the last frame.
          videoFrames = Math.ceil(Number(s.composition.durationUs) / 40_000);
        proof = {
          schemaVersion: "1.0.0",
          jobId: renderId,
          artifactSha256: "a".repeat(64),
          inputSha256: "b".repeat(64),
          timelineSha256: contentHash(s),
          renderVersion: "c".repeat(64),
          durationUs: String(videoFrames * 40_000),
          videoFrames,
          audioPresent: true,
          videoCodec: "h264",
          audioCodec: "aac",
          ...renderDimensions(s.composition, "final"),
          frameRate: { numerator: "25", denominator: "1" },
          validation: "render_worker_ffprobe_v1",
        };
        return { jobId: renderId };
      },
      async reconcile() {
        return null;
      },
      async inspect() {
        assert(proof);
        return { status: "completed", proof };
      },
      async cancel() {},
    };
    return {
      runs,
      source,
      registry,
      authority,
      executor: new ToolExecutor(
        registry,
        authority,
        new PostgresToolAuditRepository(pool, 1_000_000),
      ),
      model,
      render,
      starts: () => starts,
    };
  };
  const enable = async (
    f: AgentFixture,
    model: LanguageModel,
    config: LoopConfiguration = configuration,
  ) => {
    // The creator of a short-form run sets its platform and length in the request.
    const target = config.schemaVersion === "1.3.0" ? config.shortForm.target : undefined,
      run = await f.start(
        target && {
          targetPlatform: target.platform,
          targetDurationUs: target.durationUs,
        },
      );
    await runs.enableControlledReplay(
      owner,
      f.project,
      run.id,
      config,
      contentHash(model.capabilities),
    );
    return run;
  };
  return { permit, runs, configuration, compose, enable };
}
export type ControlledWorld = AgentRunsWorld & ReturnType<typeof controlledLoop>;
export function controlledLoopTest(
  title: string,
  redisDatabase: number,
  body: (t: TestContext, world: ControlledWorld) => Promise<void>,
): void {
  agentRunsTest(title, redisDatabase, async (t, world) => {
    const { name, url } = world;
    const controlled = controlledLoop(world);
    const savedNode = process.env.NODE_ENV,
      savedGate = process.env.EDITAGENT_REPLAY_QUALIFICATION;
    // Bounded diagnostics for failed qualification only: fixed state/phase
    // names and counts, never SQL text, parameters, identities or payloads.
    const diagnosticTimer = setTimeout(() => {
      void (async () => {
        const diagnostic = new Pool({
          connectionString: url.href,
          max: 1,
          connectionTimeoutMillis: 2000,
          statement_timeout: 2000,
        });
        try {
          const states = (
            await diagnostic.query(
              "SELECT state,checkpoint,tool_attempts FROM agent_runs ORDER BY created_at_ms DESC LIMIT 1",
            )
          ).rows;
          const waits = (
            await diagnostic.query(
              `SELECT state,wait_event_type,wait_event,cardinality(pg_blocking_pids(pid)) AS blockers,
                  CASE WHEN query LIKE '%agent_model_calls%' THEN 'model_ledger'
                    WHEN query LIKE '%agent_loop_sessions%' THEN 'loop_session'
                    WHEN query LIKE '%agent_steps%' THEN 'tool_ledger'
                    WHEN query LIKE '%editing_timelines%' THEN 'timeline'
                    WHEN query LIKE '%agent_runs%' THEN 'run_lease'
                    ELSE 'other' END AS phase
                  FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid() AND state<>'idle' ORDER BY phase LIMIT 16`,
              [name],
            )
          ).rows;
          const report = {
            schemaVersion: "1.0.0",
            purpose: "bounded_wait_diagnostic_not_acceptance",
            sourceCommit: process.env.GITHUB_SHA ?? null,
            states,
            waits,
          };
          console.info("CONTROLLED_LOOP_WAIT_DIAGNOSTIC " + JSON.stringify(report));
          const directory = path.resolve(
            __dirname,
            "../../../../.local/agent-loop-lifecycle-public",
          );
          await mkdir(directory, { recursive: true });
          await writeFile(path.join(directory, "diagnostic.json"), JSON.stringify(report) + "\n");
        } catch {
          console.info("CONTROLLED_LOOP_WAIT_DIAGNOSTIC unavailable");
        } finally {
          await diagnostic.end();
        }
      })();
    }, 5000);
    process.env.NODE_ENV = "test";
    process.env.EDITAGENT_REPLAY_QUALIFICATION = "isolated-v1";
    try {
      await body(t, { ...world, ...controlled });
    } finally {
      clearTimeout(diagnosticTimer);
      if (savedNode === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNode;
      if (savedGate === undefined) delete process.env.EDITAGENT_REPLAY_QUALIFICATION;
      else process.env.EDITAGENT_REPLAY_QUALIFICATION = savedGate;
    }
  });
}
