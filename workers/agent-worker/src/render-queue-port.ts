import type { Pool } from "pg";
import type { JobQueue } from "@editagent/domain";
import { enqueueJob, timelineRenderJob } from "@editagent/job-queue";
import { RenderValidationV1Schema } from "@editagent/schemas";
import {
  AgentError,
  PlanningError,
  newAgentId,
  type AgentRenderPort,
  type AgentRenderRequest,
} from "@editagent/agent-core";
import { LedgerRenderPort } from "./render-port.js";

/** The render of a run of a configured planner. A run outlives the session of its creator, so this
 * port has no session and calls no API: it writes the same job that the API writes for the same
 * request. The loop calls `start` inside `renderAdmission`, whose transaction holds the membership,
 * the project and the current state of the timeline until the job is stored. */
export class QueueTimelineRenderPort extends LedgerRenderPort implements AgentRenderPort {
  constructor(
    pool: Pool,
    queue: JobQueue,
    private readonly renderVersion: string,
  ) {
    super(pool, queue);
    if (!/^[a-f0-9]{64}$/.test(renderVersion)) throw new AgentError("invalid_input");
  }
  async start(input: AgentRenderRequest, _signal: AbortSignal) {
    await this.admitted(input);
    const { jobId } = await enqueueJob(
      this.deps(),
      timelineRenderJob({
        id: newAgentId(),
        actor: input.actorId,
        timeline: input.timeline,
        requestId: this.requestId(input.receiptId),
        // What the API takes when a request names no profile.
        profile: "final",
        renderVersion: this.renderVersion,
      }),
    );
    return { jobId };
  }
  async inspect(project: string, id: string, _signal: AbortSignal) {
    const row = (
      await this.pool.query<{ status: string; proof: unknown }>(
        `SELECT j.status,v.proof FROM agent_runs r JOIN agent_loop_sessions s ON s.run_id=r.id
        JOIN jobs j ON j.id=s.render_job_id LEFT JOIN render_output_validations v ON v.job_id=j.id AND v.project_id=r.project_id
        WHERE r.project_id=$1 AND s.render_job_id=$2 AND r.runtime_driver='controlled-loop-v1'
        AND j.job_type='render.remotion' AND j.subject_kind='project' AND j.subject_id=$1`,
        [project, id],
      )
    ).rows[0];
    if (!row) throw new AgentError("not_found");
    if (row.status === "Failed" || row.status === "Cancelled") return { status: "failed" as const };
    if (row.status !== "Completed") return { status: "pending" as const };
    const proof = RenderValidationV1Schema.safeParse(row.proof);
    if (!proof.success) throw new PlanningError("OUTPUT_INVALID");
    return { status: "completed" as const, proof: proof.data };
  }
}
