import {
  EMPTY_CREATIVE_MEMORY,
  type CreativeMemoryChange,
  type CreativeMemoryV1,
  type ProjectId,
  type ProjectRepository,
  type TimelineId,
  type UserId,
} from "@editagent/domain";
import { ProjectForbiddenError, ProjectNotFoundError } from "./project-access.js";

export interface RememberedStyle {
  /** 0 while the Project remembers nothing. */
  readonly revision: number;
  /** The timeline state that the last change was made for. */
  readonly timelineSha256: string | null;
  readonly memory: CreativeMemoryV1;
}

export interface CreativeMemories {
  find(project: ProjectId): Promise<RememberedStyle | null>;
  /** Checks the access of the actor again, with the write. A timeline or font of another Project is
   * refused. */
  save(
    actor: UserId,
    project: ProjectId,
    timeline: TimelineId | null,
    change: CreativeMemoryChange,
  ): Promise<RememberedStyle>;
}

/** The style that a Project remembers, as its members see and change it (US-409). */
export class ProjectCreativeMemory {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly memories: CreativeMemories,
  ) {}

  async read(actor: UserId, project: ProjectId): Promise<RememberedStyle> {
    await this.authorize(actor, project, "read");
    return (
      (await this.memories.find(project)) ?? {
        revision: 0,
        timelineSha256: null,
        memory: EMPTY_CREATIVE_MEMORY,
      }
    );
  }

  /** What a person chooses replaces what the AI chose. */
  async change(
    actor: UserId,
    project: ProjectId,
    timeline: TimelineId | null,
    change: CreativeMemoryChange,
  ): Promise<RememberedStyle> {
    await this.authorize(actor, project, "write");
    return this.memories.save(actor, project, timeline, change);
  }

  private async authorize(actor: UserId, id: ProjectId, access: "read" | "write"): Promise<void> {
    const loaded = await this.projects.findById(id);
    const role = loaded?.project.isListed() ? loaded.project.roleOf(actor) : null;
    if (role === null) throw new ProjectNotFoundError();
    if (access === "write" && role !== "owner" && role !== "editor")
      throw new ProjectForbiddenError("Only an Owner or Editor can change the style memory.");
  }
}
