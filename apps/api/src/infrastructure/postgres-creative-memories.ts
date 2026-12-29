import type { CreativeMemoryChange, ProjectId, TimelineId, UserId } from "@editagent/domain";
import { PostgresCreativeMemoryStore, ToolError } from "@editagent/tool-sdk";
import type { Pool } from "pg";
import type { CreativeMemories, RememberedStyle } from "../application/creative-memory.js";
import { ProjectNotFoundError } from "../application/project-access.js";

/** The settings write the same rows as the agent tool, through the same store and its checks. */
export class PostgresCreativeMemories implements CreativeMemories {
  private readonly store: PostgresCreativeMemoryStore;

  constructor(pool: Pool) {
    this.store = new PostgresCreativeMemoryStore(pool);
  }

  find(project: ProjectId): Promise<RememberedStyle | null> {
    return this.store.read(project);
  }

  async save(
    actor: UserId,
    project: ProjectId,
    timeline: TimelineId | null,
    change: CreativeMemoryChange,
  ): Promise<RememberedStyle> {
    try {
      return await this.store.record({
        projectId: project,
        actorId: actor,
        timelineId: timeline,
        executionId: null,
        origin: "user_settings",
        change,
      });
    } catch (error) {
      if (error instanceof ToolError && error.code === "denied") throw new ProjectNotFoundError();
      throw error;
    }
  }
}
