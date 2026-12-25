/** Shared by the US-409 tests: the rows of the memory table, with the rules of the real store. A
 * second store over the same rows is another process. PostgreSQL itself, with the role, timeline
 * and font checks, is tested in apps/api/src/infrastructure/creative-memory.integration.test.ts. */
import {
  EMPTY_CREATIVE_MEMORY,
  creativeMemory,
  type CreativeMemoryChange,
} from "@editagent/domain";
import {
  decideMemoryWrite,
  type CreativeMemoryStore,
  type CreativeMemoryWrite,
  type StoredCreativeMemory,
} from "@editagent/tool-sdk";

export class StyleMemory implements CreativeMemoryStore {
  /** The state of the timeline that a decision is tied to. The world of a test sets it. */
  timelineSha256: () => string = () => "0".repeat(64);
  constructor(
    readonly rows: (CreativeMemoryWrite & {
      revision: number;
      json: string;
      timelineSha256: string | null;
    })[] = [],
  ) {}
  async read(projectId: string): Promise<StoredCreativeMemory | null> {
    const row = this.rows.filter((r) => r.projectId === projectId).at(-1);
    return row
      ? {
          revision: row.revision,
          timelineSha256: row.timelineSha256,
          memory: creativeMemory(JSON.parse(row.json)),
        }
      : null;
  }
  async record(write: CreativeMemoryWrite, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const before = await this.read(write.projectId),
      memory = decideMemoryWrite(before?.memory ?? EMPTY_CREATIVE_MEMORY, write);
    if (!memory)
      return {
        ...(before ?? { revision: 0, timelineSha256: null, memory: EMPTY_CREATIVE_MEMORY }),
        changed: false,
      };
    const revision = (before?.revision ?? 0) + 1,
      timelineSha256 = write.timelineId === null ? null : this.timelineSha256();
    this.rows.push({ ...write, revision, timelineSha256, json: JSON.stringify(memory) });
    return { revision, timelineSha256, memory, changed: true };
  }
  /** What the settings route does. */
  settings(projectId: string, actorId: string, change: CreativeMemoryChange) {
    return this.record({
      projectId,
      actorId,
      timelineId: null,
      executionId: null,
      origin: "user_settings",
      change,
    });
  }
}
